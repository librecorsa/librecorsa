/**
 * SimTransport binary ABI: the TypeScript mirror of `crates/lc-sim/src/abi.rs` (docs/architecture/binary-abi.md).
 *
 * One `SharedArrayBuffer` (or a plain `ArrayBuffer`, or a sidecar WebSocket frame) laid out as Rust's `#[repr(C)]`
 * `SimSharedBuffer`: little-endian, 64-byte aligned sections, no implicit padding. The field tables below are the
 * single source of the layout on this side; `layoutFingerprintText()` prints them in the canonical form Rust prints,
 * and the two SHA-256 digests must match `EXPECTED_ABI_SHA256` (src/lib/sim/transport/abi-test.ts checks it).
 *
 * Worker-safe: no DOM, no three.js, no imports at all. Every accessor reads and writes through one `DataView` and
 * allocates nothing (the u64 accessors return a `bigint`, the one exception, and are used once per frame at most).
 */

// ---- constants (identical names and values to abi.rs)

/** `"LCV4"` read as a big-endian u32 */
export const ABI_MAGIC = 0x4c435634;
/** Bumped on any layout change */
export const ABI_VERSION = 2;
export const MAX_GRID_CARS = 20;
export const TRACK_FLUX_SECTORS = 64;
/** Outer fixed step (s, 500 Hz) */
export const FIXED_DT_S = 0.002;
/** Player-car substeps per fixed step (2 kHz) */
export const PLAYER_SUBSTEPS = 4;
/** AI substeps per fixed step on Web WASM (1 kHz) */
export const WEB_AI_SUBSTEPS = 2;
export const HUD_RADAR_ENTRIES = MAX_GRID_CARS;
export const SAB_CMD_SLOTS = 2;
export const SAB_POSE_SLOTS = 3;
export const SAB_HUD_SLOTS = 3;
export const SAB_FLUX_SLOTS = 3;
export const SAB_FIELD_SLOTS = 3;
/** Contacts kept in a `FieldFrame`'s ring */
export const FIELD_INCIDENTS = 32;
export const FFB_RING_LEN = 256;

export const SAB_HEADER_OFFSET = 0;
export const SAB_CMD_OFFSET = 64;
export const SAB_POSES_OFFSET = 320;
export const SAB_HUD_OFFSET = 11_840;
export const SAB_FLUX_OFFSET = 16_448;
export const SAB_FFB_RING_OFFSET = 22_784;
export const SAB_FIELD_OFFSET = 23_808;
/** The page's per-frame targets for the AI cars (one; the sim latches it between step batches) */
export const SAB_FIELD_CMD_OFFSET = 27_456;
export const SAB_TOTAL_BYTES = 27_648;

/** SHA-256 of `layoutFingerprintText()`, pinned in abi.rs (`PINNED_LAYOUT_SHA256`) */
export const EXPECTED_ABI_SHA256 = '7b72a6e351866c478a19e8eaff1e65b1ed5eeca63a186667140f8f130e9a7e16';

// ---- field tables

export type ScalarKind = 'u8' | 'i8' | 'u16' | 'u32' | 'u64' | 'f32' | 'f64';
const SCALAR_SIZE: Record<ScalarKind, number> = { u8: 1, i8: 1, u16: 2, u32: 4, u64: 8, f32: 4, f64: 8 };

/** One field: byte offset in its struct, innermost element kind and flattened element count (as abi.rs records it) */
export interface AbiField {
  readonly name: string;
  readonly offset: number;
  readonly size: number;
  /** Scalar type, or the name of a nested struct */
  readonly kind: string;
  readonly count: number;
  /** Bytes per element */
  readonly stride: number;
}

export interface AbiStruct<F extends string = string> {
  readonly name: string;
  readonly size: number;
  readonly align: number;
  readonly fields: readonly AbiField[];
  /** The fields by name */
  readonly f: Readonly<Record<F, AbiField>>;
}

type FieldSpec = readonly [name: string, offset: number, kind: string, count: number];

const structSizes = new Map<string, number>();

/** Builds a struct table and checks it the way abi.rs does: contiguous fields that tile 0..size exactly */
function defineStruct<const S extends readonly FieldSpec[]>(name: string, size: number, align: number, specs: S): AbiStruct<S[number][0]> {
  const fields: AbiField[] = [];
  let cursor = 0;
  for (const [fname, offset, kind, count] of specs) {
    const stride = kind in SCALAR_SIZE ? SCALAR_SIZE[kind as ScalarKind] : structSizes.get(kind);
    if (stride === undefined) throw new Error(`abi: ${name}.${fname} has unknown kind ${kind}`);
    if (offset !== cursor) throw new Error(`abi: ${name}.${fname} at ${offset}, expected ${cursor} (implicit padding or overlap)`);
    const fsize = stride * count;
    fields.push({ name: fname, offset, size: fsize, kind, count, stride });
    cursor += fsize;
  }
  if (cursor !== size) throw new Error(`abi: ${name} fields end at ${cursor}, size ${size} (implicit tail padding)`);
  if (size % align !== 0) throw new Error(`abi: ${name} size ${size} not a multiple of align ${align}`);
  structSizes.set(name, size);
  return { name, size, align, fields, f: Object.fromEntries(fields.map((x) => [x.name, x])) as Record<S[number][0], AbiField> };
}

export const SimSharedHeader = defineStruct('SimSharedHeader', 64, 64, [
  ['abi_magic', 0, 'u32', 1],
  ['abi_version', 4, 'u32', 1],
  ['pose_front_idx', 8, 'u32', 1],
  ['pose_seq', 12, 'u32', 1],
  ['hud_front_idx', 16, 'u32', 1],
  ['hud_seq', 20, 'u32', 1],
  ['flux_front_idx', 24, 'u32', 1],
  ['flux_seq', 28, 'u32', 1],
  ['cmd_write_seq', 32, 'u32', 1],
  ['cmd_read_seq', 36, 'u32', 1],
  ['ffb_write_idx', 40, 'u32', 1],
  ['ffb_read_idx', 44, 'u32', 1],
  ['wake_word', 48, 'u32', 1],
  ['field_front_idx', 52, 'u32', 1],
  ['field_seq', 56, 'u32', 1],
  ['_pad', 60, 'u32', 1],
] as const);

export const InputCommand = defineStruct('InputCommand', 128, 64, [
  ['seq', 0, 'u32', 1],
  ['flags', 4, 'u32', 1],
  ['wall_ms', 8, 'f64', 1],
  ['frame_dt_s', 16, 'f64', 1],
  ['throttle', 24, 'f32', 1],
  ['brake', 28, 'f32', 1],
  ['steer', 32, 'f32', 1],
  ['clutch', 36, 'f32', 1],
  ['handbrake', 40, 'f32', 1],
  ['steer_left', 44, 'f32', 1],
  ['steer_right', 48, 'f32', 1],
  ['pad_steer', 52, 'f32', 1],
  ['kb_steer', 56, 'f32', 1],
  ['rim_deg', 60, 'f32', 1],
  ['ffb_dt_s', 64, 'f32', 1],
  ['folded_frames', 68, 'u32', 1],
  ['rc_flags', 72, 'u32', 1],
  ['car_id', 76, 'u32', 1],
  ['_pad', 80, 'u8', 48],
] as const);

export const CarPoseFrame = defineStruct('CarPoseFrame', 192, 64, [
  ['pos', 0, 'f64', 3],
  /** [x, y, z, w] */
  ['quat', 24, 'f64', 4],
  ['vel', 56, 'f32', 3],
  ['yaw_rate', 68, 'f32', 1],
  ['steer_angle', 72, 'f32', 1],
  ['speed_kmh', 76, 'f32', 1],
  ['track_s', 80, 'f32', 1],
  ['rpm', 84, 'f32', 1],
  ['throttle', 88, 'f32', 1],
  ['brake', 92, 'f32', 1],
  ['wheel_spin_rad', 96, 'f32', 4],
  ['wheel_hub_y', 112, 'f32', 4],
  ['wheel_slip_norm', 128, 'f32', 4],
  ['wheel_water_flux', 144, 'f32', 4],
  ['brake_disc_temp_c', 160, 'f32', 4],
  ['car_index', 176, 'u16', 1],
  ['gear', 178, 'i8', 1],
  ['active_aero_mode', 179, 'u8', 1],
  ['surface_codes', 180, 'u8', 4],
  ['flags', 184, 'u32', 1],
  ['diffuser_vel_ms', 188, 'f32', 1],
] as const);

export const RadarEntry = defineStruct('RadarEntry', 16, 4, [
  ['rel_x_m', 0, 'f32', 1],
  ['rel_z_m', 4, 'f32', 1],
  ['rel_yaw_rad', 8, 'f32', 1],
  ['flags_and_pos', 12, 'u32', 1],
] as const);

export const HudFrame = defineStruct('HudFrame', 1536, 64, [
  ['abi_magic', 0, 'u32', 1],
  ['abi_version', 4, 'u32', 1],
  ['tick_seq', 8, 'u32', 1],
  ['epoch', 12, 'u32', 1],
  ['sim_time_s', 16, 'f64', 1],
  ['wall_ms', 24, 'f64', 1],
  ['current_lap_ms', 32, 'f64', 1],
  ['last_lap_ms', 40, 'f64', 1],
  ['best_lap_ms', 48, 'f64', 1],
  ['delta_best_s', 56, 'f64', 1],
  ['speed_kmh', 64, 'f32', 1],
  ['rpm', 68, 'f32', 1],
  ['redline_rpm', 72, 'f32', 1],
  ['shift_rpm', 76, 'f32', 1],
  ['throttle', 80, 'f32', 1],
  ['brake', 84, 'f32', 1],
  ['clutch', 88, 'f32', 1],
  ['steer_norm', 92, 'f32', 1],
  ['lat_g', 96, 'f32', 1],
  ['lon_g', 100, 'f32', 1],
  ['vert_g', 104, 'f32', 1],
  ['yaw_rate_rad_s', 108, 'f32', 1],
  ['pitch_rad', 112, 'f32', 1],
  ['roll_rad', 116, 'f32', 1],
  ['ride_height_front_m', 120, 'f32', 1],
  ['ride_height_rear_m', 124, 'f32', 1],
  ['rack_torque_nm', 128, 'f32', 1],
  ['ffb_norm', 132, 'f32', 1],
  ['fuel_kg', 136, 'f32', 1],
  ['fuel_capacity_kg', 140, 'f32', 1],
  ['ers_energy_j', 144, 'f32', 1],
  ['ers_capacity_j', 148, 'f32', 1],
  ['ers_deploy_kw', 152, 'f32', 1],
  ['ers_harvest_kw', 156, 'f32', 1],
  ['wake_df_deficit', 160, 'f32', 1],
  ['wake_cooling_deficit', 164, 'f32', 1],
  ['track_s_m', 168, 'f32', 1],
  ['lateral_offset_m', 172, 'f32', 1],
  ['gear', 176, 'i8', 1],
  ['active_aero_mode', 177, 'u8', 1],
  ['ers_mode', 178, 'u8', 1],
  ['overtake_state', 179, 'u8', 1],
  ['lap_count', 180, 'u16', 1],
  ['race_pos', 182, 'u8', 1],
  ['race_total', 183, 'u8', 1],
  ['flag_bits', 184, 'u32', 1],
  ['sector_times_ms_valid', 188, 'u32', 1],
  ['sector_times_ms', 192, 'f32', 3],
  ['best_sector_times_ms', 204, 'f32', 3],
  ['gap_ahead_s', 216, 'f32', 1],
  ['gap_behind_s', 220, 'f32', 1],
  ['gap_leader_s', 224, 'f32', 1],
  ['penalty_s', 228, 'f32', 1],
  ['water_depth_mm', 232, 'f32', 1],
  ['ambient_temp_c', 236, 'f32', 1],
  ['track_temp_c', 240, 'f32', 1],
  ['chassis_twist_rad', 244, 'f32', 1],
  ['drs_or_aero_queue', 248, 'u32', 1],
  ['_pad_sec', 252, 'u32', 1],
  /** [corner][inner, mid, outer] */
  ['tyre_surface_temp_c', 256, 'f32', 12],
  /** [corner][inner, mid, outer] */
  ['tyre_bulk_temp_c', 304, 'f32', 12],
  ['tyre_carcass_temp_c', 352, 'f32', 4],
  ['tyre_gas_temp_c', 368, 'f32', 4],
  ['tyre_pressure_kpa', 384, 'f32', 4],
  ['rim_temp_c', 400, 'f32', 4],
  ['brake_disc_temp_c', 416, 'f32', 4],
  ['brake_pad_temp_c', 432, 'f32', 4],
  ['tyre_wear', 448, 'f32', 4],
  ['tyre_graining', 464, 'f32', 4],
  ['tyre_blistering', 480, 'f32', 4],
  ['flat_spot_amp_mm', 496, 'f32', 4],
  ['pneumatic_trail_m', 512, 'f32', 4],
  ['slip_ratio', 528, 'f32', 4],
  ['slip_angle_rad', 544, 'f32', 4],
  ['normal_load_n', 560, 'f32', 4],
  ['hydroplane_lift_frac', 576, 'f32', 4],
  ['wheel_rpm', 592, 'f32', 4],
  ['lock_share', 608, 'f32', 4],
  ['marble_pickup', 624, 'f32', 4],
  ['susp_travel_m', 640, 'f32', 4],
  ['guide_grip', 656, 'f32', 1],
  ['_pad_corners', 660, 'u8', 44],
  ['radar', 704, 'RadarEntry', 20],
  ['sim_step_us', 1024, 'f32', 1],
  ['physics_version', 1028, 'u32', 1],
  ['backend_mode', 1032, 'u32', 1],
  ['active_car_count', 1036, 'u32', 1],
  ['state_hash_lo', 1040, 'u64', 1],
  ['road_pitch_rad', 1048, 'f32', 1],
  ['road_roll_rad', 1052, 'f32', 1],
  ['tyre_grip_carcass_temp_c', 1056, 'f32', 12],
  ['damage_body', 1104, 'f32', 4],
  ['damage_suspension', 1120, 'f32', 4],
  ['damage_overall', 1136, 'f32', 1],
  ['damage_flags', 1140, 'u32', 1],
  ['downforce_n', 1144, 'f32', 2],
  ['drag_n', 1152, 'f32', 1],
  ['coolant_temp_c', 1156, 'f32', 1],
  ['power_derate', 1160, 'f32', 1],
  ['brake_bias_front', 1164, 'f32', 1],
  /** Times car 0 was put back after its state blew up or it fell through the world */
  ['lost_recoveries', 1168, 'u32', 1],
  /** Seconds car 0 spent against a barrier above 2 m/s (the TS `WALL_CONTACT_MIN_SPEED_MS`), back to 0 when it is placed */
  ['wall_contact_s', 1172, 'f32', 1],
  /** `HUD_TRACK_LIMIT_FLAG` bits: latched wheel-off flags for car 0 */
  ['track_limit_flags', 1176, 'u32', 1],
  /** Max signed metres each wheel's inboard edge exceeded track limits [FL, FR, RL, RR] */
  ['wheel_off_edge_m', 1180, 'f32', 4],
  ['total_power_kw', 1196, 'f32', 1],
  /** J left of a capped lap's deployment; −1 on a car with no cap */
  ['ers_deploy_left_j', 1200, 'f32', 1],
  ['ers_recharge_left_j', 1204, 'f32', 1],
  /** 0: no recharge limit, and no reading of what is left */
  ['ers_recharge_limit_j', 1208, 'f32', 1],
  ['brake_core_temp_c', 1212, 'f32', 4],
  ['brake_pad_mu', 1228, 'f32', 4],
  /** [corner][inner, mid, outer] */
  ['tyre_band_wear', 1244, 'f32', 12],
  /** 0..1: physical kerb hit level [FL, FR, RL, RR] */
  ['wheel_kerb_hit', 1292, 'f32', 4],
  /** Hz: physical kerb hit rate [left, right] */
  ['kerb_hit_hz', 1308, 'f32', 2],
  ['_reserved', 1316, 'u8', 220],
] as const);

export const TrackSectorEntry = defineStruct('TrackSectorEntry', 32, 4, [
  ['rubber', 0, 'f32', 1],
  ['marbles', 4, 'f32', 1],
  ['water_depth_mm', 8, 'f32', 1],
  ['drying_ribbon', 12, 'f32', 1],
  ['temp_delta_c', 16, 'f32', 1],
  ['spray_flux', 20, 'f32', 1],
  ['dirty_gravel', 24, 'f32', 1],
  ['_pad', 28, 'f32', 1],
] as const);

export const TrackSectorFluxBuffer = defineStruct('TrackSectorFluxBuffer', 2112, 64, [
  ['seq', 0, 'u32', 1],
  ['sector_count', 4, 'u32', 1],
  ['track_length_m', 8, 'f32', 1],
  ['rain_intensity', 12, 'f32', 1],
  ['ambient_temp_c', 16, 'f32', 1],
  ['base_track_temp_c', 20, 'f32', 1],
  ['wind_xz_ms', 24, 'f32', 2],
  ['_pad', 32, 'u8', 32],
  ['sectors', 64, 'TrackSectorEntry', 64],
] as const);

/** One grid place's race status in a `FieldFrame` (an empty place all zero) */
export const CarStatusEntry = defineStruct('CarStatusEntry', 32, 4, [
  ['fuel_kg', 0, 'f32', 1],
  ['damage_overall', 4, 'f32', 1],
  /** FL, FR, RL, RR: 0..255 = 0..100 % of the tread gone */
  ['tyre_wear', 8, 'u8', 4],
  ['tyre_compound', 12, 'u8', 1],
  /** 0 none, 1 requested, 2 in the lane, 3 in the box, 4 leaving */
  ['pit_state', 13, 'u8', 1],
  ['laps', 14, 'u16', 1],
  ['last_lap_s', 16, 'f32', 1],
  ['best_lap_s', 20, 'f32', 1],
  ['current_lap_s', 24, 'f32', 1],
  /** `CAR_STATUS_FLAG` bits */
  ['flags', 28, 'u32', 1],
] as const);

/** One contact in a `FieldFrame`'s ring */
export const IncidentEntry = defineStruct('IncidentEntry', 16, 4, [
  ['step_lo', 0, 'u32', 1],
  ['car_a', 4, 'u8', 1],
  /** 255: a wall */
  ['car_b', 5, 'u8', 1],
  /** 0 car to car, 1 car to wall */
  ['kind', 6, 'u8', 1],
  /** 0..3 by the damage it did */
  ['severity', 7, 'u8', 1],
  /** Closing speed (m/s) */
  ['impact_ms', 8, 'f32', 1],
  /** Where car a was (m along the AI track) */
  ['track_s_m', 12, 'f32', 1],
] as const);

/** The field's race state, published with the poses (triple-buffered) */
export const FieldFrame = defineStruct('FieldFrame', 1216, 64, [
  ['seq', 0, 'u32', 1],
  /** The pose publish it goes with */
  ['pose_seq', 4, 'u32', 1],
  ['step_lo', 8, 'u32', 1],
  /** Contacts recorded since the race start (down again after a snapshot restore) */
  ['incident_total', 12, 'u32', 1],
  /** Bit i: grid place i has a car */
  ['cars_live', 16, 'u32', 1],
  /** Bit i: grid place i has an autonomous driver */
  ['ai_driven', 20, 'u32', 1],
  ['_pad', 24, 'u32', 10],
  ['cars', 64, 'CarStatusEntry', 20],
  /** Ring: incident k at `k % FIELD_INCIDENTS` */
  ['incidents', 704, 'IncidentEntry', 32],
] as const);

/**
 * The page's per-frame targets for the AI-driven cars: written `seq`, then the arrays, then `seq_end` equal to `seq`;
 * the sim latches it at a step batch's start only when the two agree and differ from the last it latched
 */
export const FieldCommand = defineStruct('FieldCommand', 192, 64, [
  ['seq', 0, 'u32', 1],
  ['_pad', 4, 'u32', 3],
  /** m/s: NaN no cap, ≤ 0 come to a stop */
  ['cap_ms', 16, 'f32', 20],
  /** m, + right, off the car's line: NaN none; held to ±6 m */
  ['line_bias_m', 96, 'f32', 20],
  /** Written last, equal to `seq` */
  ['seq_end', 176, 'u32', 1],
  ['_pad2', 180, 'u32', 3],
] as const);

export const SimSharedBuffer = defineStruct('SimSharedBuffer', 27_648, 64, [
  ['header', 0, 'SimSharedHeader', 1],
  ['cmd', 64, 'InputCommand', 2],
  /** [slot][car] */
  ['poses', 320, 'CarPoseFrame', 60],
  ['hud', 11_840, 'HudFrame', 3],
  ['flux', 16_448, 'TrackSectorFluxBuffer', 3],
  ['ffb_ring', 22_784, 'f32', 256],
  ['field', 23_808, 'FieldFrame', 3],
  ['field_cmd', 27_456, 'FieldCommand', 1],
] as const);

/** Every struct, in the order the fingerprint lists them (entries before the structs that hold them) */
export const ABI_STRUCTS: readonly AbiStruct[] = [
  SimSharedHeader,
  InputCommand,
  CarPoseFrame,
  RadarEntry,
  HudFrame,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  CarStatusEntry,
  IncidentEntry,
  FieldFrame,
  FieldCommand,
  SimSharedBuffer,
];

// The section constants agree with the SimSharedBuffer table (abi.rs asserts the same at compile time)
{
  const s = SimSharedBuffer.f;
  const want: [AbiField, number][] = [
    [s.header, SAB_HEADER_OFFSET],
    [s.cmd, SAB_CMD_OFFSET],
    [s.poses, SAB_POSES_OFFSET],
    [s.hud, SAB_HUD_OFFSET],
    [s.flux, SAB_FLUX_OFFSET],
    [s.ffb_ring, SAB_FFB_RING_OFFSET],
    [s.field, SAB_FIELD_OFFSET],
    [s.field_cmd, SAB_FIELD_CMD_OFFSET],
  ];
  for (const [field, off] of want) if (field.offset !== off) throw new Error(`abi: section ${field.name} at ${field.offset}, constant says ${off}`);
  if (SimSharedBuffer.size !== SAB_TOTAL_BYTES) throw new Error('abi: SAB_TOTAL_BYTES disagrees with SimSharedBuffer');
  if (s.poses.count !== SAB_POSE_SLOTS * MAX_GRID_CARS || s.cmd.count !== SAB_CMD_SLOTS || s.hud.count !== SAB_HUD_SLOTS) throw new Error('abi: slot counts');
  if (s.flux.count !== SAB_FLUX_SLOTS || s.ffb_ring.count !== FFB_RING_LEN || HudFrame.f.radar.count !== HUD_RADAR_ENTRIES) throw new Error('abi: slot counts');
  if (TrackSectorFluxBuffer.f.sectors.count !== TRACK_FLUX_SECTORS) throw new Error('abi: flux sector count');
  if (s.field.count !== SAB_FIELD_SLOTS || FieldFrame.f.cars.count !== MAX_GRID_CARS || FieldFrame.f.incidents.count !== FIELD_INCIDENTS) throw new Error('abi: field counts');
  if (FieldCommand.f.cap_ms.count !== MAX_GRID_CARS || FieldCommand.f.line_bias_m.count !== MAX_GRID_CARS) throw new Error('abi: field command counts');
}

// ---- layout fingerprint

function f64BitsHex(v: number): string {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
}

/** The canonical layout text, byte-for-byte as abi.rs `layout_fingerprint_text()` prints it */
export function layoutFingerprintText(): string {
  const consts: [string, number][] = [
    ['ABI_MAGIC', ABI_MAGIC],
    ['ABI_VERSION', ABI_VERSION],
    ['MAX_GRID_CARS', MAX_GRID_CARS],
    ['TRACK_FLUX_SECTORS', TRACK_FLUX_SECTORS],
    ['PLAYER_SUBSTEPS', PLAYER_SUBSTEPS],
    ['WEB_AI_SUBSTEPS', WEB_AI_SUBSTEPS],
    ['HUD_RADAR_ENTRIES', HUD_RADAR_ENTRIES],
    ['SAB_CMD_SLOTS', SAB_CMD_SLOTS],
    ['SAB_POSE_SLOTS', SAB_POSE_SLOTS],
    ['SAB_HUD_SLOTS', SAB_HUD_SLOTS],
    ['SAB_FLUX_SLOTS', SAB_FLUX_SLOTS],
    ['SAB_FIELD_SLOTS', SAB_FIELD_SLOTS],
    ['FIELD_INCIDENTS', FIELD_INCIDENTS],
    ['FFB_RING_LEN', FFB_RING_LEN],
    ['SAB_HEADER_OFFSET', SAB_HEADER_OFFSET],
    ['SAB_CMD_OFFSET', SAB_CMD_OFFSET],
    ['SAB_POSES_OFFSET', SAB_POSES_OFFSET],
    ['SAB_HUD_OFFSET', SAB_HUD_OFFSET],
    ['SAB_FLUX_OFFSET', SAB_FLUX_OFFSET],
    ['SAB_FFB_RING_OFFSET', SAB_FFB_RING_OFFSET],
    ['SAB_FIELD_OFFSET', SAB_FIELD_OFFSET],
    ['SAB_FIELD_CMD_OFFSET', SAB_FIELD_CMD_OFFSET],
    ['SAB_TOTAL_BYTES', SAB_TOTAL_BYTES],
  ];
  let out = 'lc-sim-abi v1\n';
  for (const [name, v] of consts) out += `const ${name}=${v}\n`;
  out += `const FIXED_DT_S=f64:${f64BitsHex(FIXED_DT_S)}\n`;
  for (const s of ABI_STRUCTS) {
    out += `struct ${s.name} size=${s.size} align=${s.align}\n`;
    for (const f of s.fields) out += `field ${s.name}.${f.name} off=${f.offset} size=${f.size} kind=${f.kind} count=${f.count}\n`;
  }
  return out + 'end\n';
}

/** SHA-256 (hex) of the layout text through WebCrypto (workers, browsers and Node 20+) */
export async function layoutFingerprintSha256(): Promise<string> {
  const bytes = new TextEncoder().encode(layoutFingerprintText());
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex;
}

// ---- flag bits
// Bit assignments for the flag words. Not part of the layout fingerprint (they change no offsets). abi.rs mirrors them
// bit for bit (`input_flag`, `pose_flag`, `hud_flag`, `aero_queue_flag`, `aero_mode`, `radar_flag`, `backend_mode`), and
// its tests pin each value: change one on both sides.

/** `InputCommand.flags` */
export const INPUT_FLAG = {
  SHIFT_UP: 1 << 0,
  SHIFT_DOWN: 1 << 1,
  NEUTRAL: 1 << 2,
  SELECT_REVERSE: 1 << 3,
  SELECT_FIRST: 1 << 4,
  /** Flap button / X-mode toggle (edge) */
  TOGGLE_AERO: 1 << 5,
  OVERTAKE: 1 << 6,
  MANUAL_OVERRIDE: 1 << 7,
  /** `rim_deg` is a wheel rim angle and steer comes from it */
  STEER_RIM: 1 << 8,
  /** Pedal fields hold a real clutch / handbrake (else the car works its own clutch) */
  CLUTCH_BOUND: 1 << 9,
  HANDBRAKE_BOUND: 1 << 10,
  PIT_LIMITER: 1 << 11,
  BURNOUT: 1 << 12,
} as const;

/** `CarPoseFrame.flags` */
/** `CarStatusEntry.flags` (abi.rs `car_status_flag`) */
export const CAR_STATUS_FLAG = {
  AI_DRIVEN: 1 << 0,
  HELD: 1 << 1,
  PACE_CAPPED: 1 << 2,
  /** The car drives the page's racecraft alone (its cap and bias as sent): the first field command or `set_page_racecraft` */
  PAGE_RACECRAFT: 1 << 3,
  RETIRED: 1 << 4,
  TERMINAL_DAMAGE: 1 << 5,
  /** Under 1 m along the lap in 5 s */
  STUCK: 1 << 6,
  PUNCTURE_ANY: 1 << 7,
  IN_CONTACT: 1 << 8,
  WHEEL_OFF_FL: 1 << 9,
  WHEEL_OFF_FR: 1 << 10,
  WHEEL_OFF_RL: 1 << 11,
  WHEEL_OFF_RR: 1 << 12,
  ALL_FOUR_OFF: 1 << 13,
} as const;

/** `HudFrame.track_limit_flags` (abi.rs `hud_track_limit_flag`) */
export const HUD_TRACK_LIMIT_FLAG = {
  WHEEL_OFF_FL: 1 << 0,
  WHEEL_OFF_FR: 1 << 1,
  WHEEL_OFF_RL: 1 << 2,
  WHEEL_OFF_RR: 1 << 3,
  ALL_FOUR_OFF: 1 << 4,
} as const;

export const POSE_FLAG = {
  VALID: 1 << 0,
  PLAYER: 1 << 1,
  ON_TRACK: 1 << 2,
  WALL_CONTACT: 1 << 3,
  IN_PIT: 1 << 4,
  RETIRED: 1 << 5,
  BRAKE_LIGHT: 1 << 6,
  HEADLIGHTS: 1 << 7,
  RAIN_LIGHT: 1 << 8,
  ERS_HARVEST_LIGHT: 1 << 9,
} as const;

/** `HudFrame.flag_bits` */
export const HUD_FLAG = {
  GREEN: 1 << 0,
  YELLOW: 1 << 1,
  DOUBLE_YELLOW: 1 << 2,
  SAFETY_CAR: 1 << 3,
  VSC: 1 << 4,
  RED: 1 << 5,
  BLUE: 1 << 6,
  CHEQUERED: 1 << 7,
  PIT_LIMITER: 1 << 8,
  TC_ACTIVE: 1 << 9,
  ABS_ACTIVE: 1 << 10,
  LAP_INVALID: 1 << 11,
  WALL_CONTACT: 1 << 12,
  ENGINE_STALLED: 1 << 13,
  /** The car has a battery (hybrid or electric drive): the hybrid rows have something to show */
  HAS_BATTERY: 1 << 14,
  ERS_BOOST: 1 << 15,
  OVERTAKE_AUTO: 1 << 16,
  MOTOR_PUSH: 1 << 17,
} as const;

/**
 * `HudFrame.damage_flags`. The punctures go in the damage model's corner order, FR FL RR RL (as `damage_suspension`),
 * not the vehicle's FL FR RL RR
 */
export const HUD_DAMAGE_FLAG = {
  PUNCTURE_FR: 1 << 0,
  PUNCTURE_FL: 1 << 1,
  PUNCTURE_RR: 1 << 2,
  PUNCTURE_RL: 1 << 3,
  /** The damage put the car out */
  TERMINAL: 1 << 4,
  /** Bent front suspension pulls the car left, or right (the page's `steerPull`) */
  PULL_LEFT: 1 << 5,
  PULL_RIGHT: 1 << 6,
} as const;

/** `HudFrame.drs_or_aero_queue` */
export const AERO_QUEUE_FLAG = {
  ZONE: 1 << 0,
  AVAILABLE: 1 << 1,
  OPEN: 1 << 2,
  QUEUED: 1 << 3,
  STRAIGHT_AHEAD: 1 << 4,
} as const;

/** `CarPoseFrame.active_aero_mode` / `HudFrame.active_aero_mode` */
export const AERO_MODE = { Z_MODE: 0, X_MODE: 1 } as const;

/** `RadarEntry.flags_and_pos`: race position in the low 8 bits, flags above */
export const RADAR_POS_MASK = 0xff;
export const RADAR_FLAG = {
  VALID: 1 << 8,
  LAPPED: 1 << 9,
  LAPPING: 1 << 10,
  SAME_LAP_AHEAD: 1 << 11,
  BLUE_FLAGGED: 1 << 12,
} as const;

/** `HudFrame.backend_mode` */
export const BACKEND_MODE = { TS_WORKER: 0, WASM_ST: 1, WASM_MT: 2, NATIVE_SIDECAR: 3 } as const;

/** `HudFrame.ers_mode` (lc-sim `abi::hud_ers_mode`): NONE on a car without performance modes */
export const HUD_ERS_MODE = { NONE: 0, PSH: 1, RAC: 2, BAL: 3, LIC: 4, CHR: 5 } as const;

/** `HudFrame.overtake_state` (lc-sim `abi::hud_overtake_state`): NONE outside the 2026 straight-mode rules */
export const HUD_OVERTAKE_STATE = { NONE: 0, UNAVAILABLE: 1, AVAILABLE: 2, IN_USE: 3 } as const;

// ---- zero-allocation views

export type AbiBuffer = ArrayBuffer | SharedArrayBuffer;

/** A struct image at a byte offset in a buffer: every field read and written little-endian through one DataView */
export class StructView<F extends string = string> {
  readonly view: DataView;
  /** Byte offset of this struct in `view` */
  base: number;

  constructor(
    readonly layout: AbiStruct<F>,
    buffer: AbiBuffer | DataView,
    base = 0
  ) {
    this.view = buffer instanceof DataView ? buffer : new DataView(buffer);
    this.base = base;
    if (base < 0 || base + layout.size > this.view.byteLength) throw new RangeError(`${layout.name} at ${base} overruns a ${this.view.byteLength}-byte buffer`);
  }

  /** Points the view at another struct of the same kind (no allocation) */
  at(base: number): this {
    if (base < 0 || base + this.layout.size > this.view.byteLength) throw new RangeError(`${this.layout.name} at ${base} overruns the buffer`);
    this.base = base;
    return this;
  }

  /** A scalar field's element `i` (u64: as a Number, exact up to 2^53; see getU64) */
  get(field: AbiField, i = 0): number {
    const o = this.base + field.offset + i * field.stride;
    const v = this.view;
    switch (field.kind) {
      case 'f32':
        return v.getFloat32(o, true);
      case 'f64':
        return v.getFloat64(o, true);
      case 'u32':
        return v.getUint32(o, true);
      case 'u16':
        return v.getUint16(o, true);
      case 'u8':
        return v.getUint8(o);
      case 'i8':
        return v.getInt8(o);
      case 'u64':
        return v.getUint32(o, true) + v.getUint32(o + 4, true) * 4294967296;
      default:
        throw new TypeError(`${this.layout.name}.${field.name} is a struct field`);
    }
  }

  set(field: AbiField, value: number, i = 0): void {
    const o = this.base + field.offset + i * field.stride;
    const v = this.view;
    switch (field.kind) {
      case 'f32':
        v.setFloat32(o, value, true);
        return;
      case 'f64':
        v.setFloat64(o, value, true);
        return;
      case 'u32':
        v.setUint32(o, value >>> 0, true);
        return;
      case 'u16':
        v.setUint16(o, value, true);
        return;
      case 'u8':
        v.setUint8(o, value);
        return;
      case 'i8':
        v.setInt8(o, value);
        return;
      case 'u64':
        v.setUint32(o, value % 4294967296 >>> 0, true);
        v.setUint32(o + 4, Math.floor(value / 4294967296) >>> 0, true);
        return;
      default:
        throw new TypeError(`${this.layout.name}.${field.name} is a struct field`);
    }
  }

  getU64(field: AbiField, i = 0): bigint {
    return this.view.getBigUint64(this.base + field.offset + i * field.stride, true);
  }

  setU64(field: AbiField, value: bigint, i = 0): void {
    this.view.setBigUint64(this.base + field.offset + i * field.stride, value, true);
  }

  /** Byte offset (in the buffer) of element `i` of a field, for a nested struct view's `at()` */
  offsetOf(field: AbiField, i = 0): number {
    return this.base + field.offset + i * field.stride;
  }

  /** Copies this struct's bytes into another view's struct of the same kind */
  copyTo(other: StructView<F>): void {
    if (other.layout !== this.layout) throw new TypeError('copyTo across struct kinds');
    new Uint8Array(other.view.buffer, other.view.byteOffset + other.base, this.layout.size).set(
      new Uint8Array(this.view.buffer, this.view.byteOffset + this.base, this.layout.size)
    );
  }
}

const H = SimSharedHeader.f;
type HeaderField = keyof typeof H;

export class InputCommandView extends StructView<keyof typeof InputCommand.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_CMD_OFFSET) {
    super(InputCommand, buffer, base);
  }
}

export class CarPoseFrameView extends StructView<keyof typeof CarPoseFrame.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_POSES_OFFSET) {
    super(CarPoseFrame, buffer, base);
  }
}

export class RadarEntryView extends StructView<keyof typeof RadarEntry.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_HUD_OFFSET + HudFrame.f.radar.offset) {
    super(RadarEntry, buffer, base);
  }
}

export class HudFrameView extends StructView<keyof typeof HudFrame.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_HUD_OFFSET) {
    super(HudFrame, buffer, base);
  }

  /** Tyre strip temperature `[corner][strip]` (strip 0 inner, 1 middle, 2 outer) */
  tyreSurfaceTempC(corner: number, strip: number): number {
    return this.get(HudFrame.f.tyre_surface_temp_c, corner * 3 + strip);
  }

  tyreBulkTempC(corner: number, strip: number): number {
    return this.get(HudFrame.f.tyre_bulk_temp_c, corner * 3 + strip);
  }

  /** Byte offset of radar entry `i`, for a `RadarEntryView.at()` */
  radarOffset(i: number): number {
    return this.offsetOf(HudFrame.f.radar, i);
  }
}

export class TrackSectorFluxView extends StructView<keyof typeof TrackSectorFluxBuffer.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_FLUX_OFFSET) {
    super(TrackSectorFluxBuffer, buffer, base);
  }

  /** A sector's field (`TrackSectorEntry.f.*`) */
  sector(i: number, field: AbiField): number {
    return this.view.getFloat32(this.base + TrackSectorFluxBuffer.f.sectors.offset + i * TrackSectorEntry.size + field.offset, true);
  }

  setSector(i: number, field: AbiField, value: number): void {
    this.view.setFloat32(this.base + TrackSectorFluxBuffer.f.sectors.offset + i * TrackSectorEntry.size + field.offset, value, true);
  }
}

export class CarStatusEntryView extends StructView<keyof typeof CarStatusEntry.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_FIELD_OFFSET + FieldFrame.f.cars.offset) {
    super(CarStatusEntry, buffer, base);
  }
}

export class IncidentEntryView extends StructView<keyof typeof IncidentEntry.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_FIELD_OFFSET + FieldFrame.f.incidents.offset) {
    super(IncidentEntry, buffer, base);
  }
}

export class FieldFrameView extends StructView<keyof typeof FieldFrame.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_FIELD_OFFSET) {
    super(FieldFrame, buffer, base);
  }

  /** Byte offset of grid place `car`'s status, for a `CarStatusEntryView.at()` */
  carOffset(car: number): number {
    return this.offsetOf(FieldFrame.f.cars, car);
  }

  /** Byte offset of incident `k` (its ring entry `k % FIELD_INCIDENTS`), for an `IncidentEntryView.at()` */
  incidentOffset(k: number): number {
    return this.offsetOf(FieldFrame.f.incidents, k % FIELD_INCIDENTS);
  }
}

export class FieldCommandView extends StructView<keyof typeof FieldCommand.f> {
  constructor(buffer: AbiBuffer | DataView, base = SAB_FIELD_CMD_OFFSET) {
    super(FieldCommand, buffer, base);
  }
}

/** Triple-buffered sections: their front-slot and sequence words in the header, base offset and slot stride */
export const TRIPLE_SECTIONS = {
  pose: { front: 'pose_front_idx', seq: 'pose_seq', base: SAB_POSES_OFFSET, stride: CarPoseFrame.size * MAX_GRID_CARS },
  hud: { front: 'hud_front_idx', seq: 'hud_seq', base: SAB_HUD_OFFSET, stride: HudFrame.size },
  flux: { front: 'flux_front_idx', seq: 'flux_seq', base: SAB_FLUX_OFFSET, stride: TrackSectorFluxBuffer.size },
  field: { front: 'field_front_idx', seq: 'field_seq', base: SAB_FIELD_OFFSET, stride: FieldFrame.size },
} as const satisfies Record<string, { front: HeaderField; seq: HeaderField; base: number; stride: number }>;
export type TripleSection = keyof typeof TRIPLE_SECTIONS;

/** A slot the reader holds: its index and the publish sequence it was taken at */
export interface AcquiredSlot {
  slot: number;
  seq: number;
}

/**
 * The whole shared buffer: the header's words through `Atomics` (a `SharedArrayBuffer`) or plain reads (an
 * `ArrayBuffer`, single-threaded tests and the sidecar's frames), plus the section offsets.
 */
export class SimSharedBufferView {
  readonly buffer: AbiBuffer;
  readonly view: DataView;
  /** The header as u32 words (4-byte aligned at offset 0): what `Atomics` works on */
  readonly words: Uint32Array;
  /** The same header words as i32: `Atomics.wait` / `notify` only take an Int32Array (the wake word) */
  readonly words32: Int32Array;
  /** The FFB ring's samples */
  readonly ffb: Float32Array;
  private readonly shared: boolean;

  constructor(buffer: AbiBuffer) {
    if (buffer.byteLength < SAB_TOTAL_BYTES) throw new RangeError(`SimSharedBuffer needs ${SAB_TOTAL_BYTES} bytes, got ${buffer.byteLength}`);
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.words = new Uint32Array(buffer, SAB_HEADER_OFFSET, SimSharedHeader.size / 4);
    this.words32 = new Int32Array(buffer, SAB_HEADER_OFFSET, SimSharedHeader.size / 4);
    this.ffb = new Float32Array(buffer, SAB_FFB_RING_OFFSET, FFB_RING_LEN);
    this.shared = typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;
  }

  /** A zeroed buffer stamped with the magic and version; shared when the context allows it */
  static create(shared = typeof SharedArrayBuffer !== 'undefined'): SimSharedBufferView {
    const v = new SimSharedBufferView(shared ? new SharedArrayBuffer(SAB_TOTAL_BYTES) : new ArrayBuffer(SAB_TOTAL_BYTES));
    v.store('abi_magic', ABI_MAGIC);
    v.store('abi_version', ABI_VERSION);
    return v;
  }

  /** The buffer carries this ABI's magic and version */
  compatible(): boolean {
    return this.load('abi_magic') === ABI_MAGIC && this.load('abi_version') === ABI_VERSION;
  }

  load(word: HeaderField): number {
    const i = H[word].offset >> 2;
    return this.shared ? Atomics.load(this.words, i) : this.words[i];
  }

  store(word: HeaderField, value: number): void {
    const i = H[word].offset >> 2;
    if (this.shared) Atomics.store(this.words, i, value);
    else this.words[i] = value;
  }

  private bump(word: HeaderField): number {
    const i = H[word].offset >> 2;
    if (this.shared) return (Atomics.add(this.words, i, 1) + 1) >>> 0;
    this.words[i] = (this.words[i] + 1) >>> 0;
    return this.words[i];
  }

  /** Moves the wake word and wakes every `Atomics.wait` on it (a publish or a new command) */
  wake(): void {
    const i = H.wake_word.offset >> 2;
    if (!this.shared) {
      this.words[i] = (this.words[i] + 1) >>> 0;
      return;
    }
    Atomics.add(this.words32, i, 1);
    Atomics.notify(this.words32, i);
  }

  /**
   * Blocks (a worker only: the main thread may not) until the wake word moves from `seen` or `timeoutMs` passes.
   * 'not-equal' means it had already moved
   */
  waitWake(seen: number, timeoutMs: number): 'ok' | 'not-equal' | 'timed-out' {
    if (!this.shared) return 'not-equal';
    return Atomics.wait(this.words32, H.wake_word.offset >> 2, seen | 0, timeoutMs);
  }

  // -- section offsets
  cmdOffset(slot: number): number {
    return SAB_CMD_OFFSET + (slot % SAB_CMD_SLOTS) * InputCommand.size;
  }

  poseOffset(slot: number, car: number): number {
    if (car < 0 || car >= MAX_GRID_CARS) throw new RangeError(`car ${car}`);
    return SAB_POSES_OFFSET + slot * MAX_GRID_CARS * CarPoseFrame.size + car * CarPoseFrame.size;
  }

  hudOffset(slot: number): number {
    return SAB_HUD_OFFSET + slot * HudFrame.size;
  }

  fluxOffset(slot: number): number {
    return SAB_FLUX_OFFSET + slot * TrackSectorFluxBuffer.size;
  }

  fieldOffset(slot: number): number {
    return SAB_FIELD_OFFSET + slot * FieldFrame.size;
  }

  // -- triple buffers (poses, HUD, flux): one writer, any number of readers
  /**
   * The slot the writer fills next: the one after the front. With three slots it is never the front, and a reader
   * that took the front at the last publish keeps its slot through one more publish
   */
  backSlot(section: TripleSection): number {
    return (this.load(TRIPLE_SECTIONS[section].front) + 1) % 3;
  }

  /** The writer's commit: the filled slot becomes the front, then the sequence moves (readers key on the sequence) */
  publish(section: TripleSection, slot: number): number {
    const s = TRIPLE_SECTIONS[section];
    this.store(s.front, slot);
    const seq = this.bump(s.seq);
    this.wake();
    return seq;
  }

  /** The reader's take: the front slot and its sequence, written into `out` (no allocation). False before any publish */
  acquire(section: TripleSection, out: AcquiredSlot): boolean {
    const s = TRIPLE_SECTIONS[section];
    const seq = this.load(s.seq);
    out.slot = this.load(s.front);
    // The front may have moved between the two loads: take the sequence again and settle on a consistent pair
    const again = this.load(s.seq);
    if (again !== seq) {
      out.slot = this.load(s.front);
      out.seq = this.load(s.seq);
    } else out.seq = seq;
    return out.seq !== 0;
  }

  /**
   * After reading a slot: whether its bytes were stable. The writer reuses a slot two publishes after it was the
   * front, so the read is good while fewer than two publishes have happened since the take
   */
  stillValid(section: TripleSection, taken: AcquiredSlot): boolean {
    return ((this.load(TRIPLE_SECTIONS[section].seq) - taken.seq) >>> 0) < 2;
  }

  // -- input commands (double buffer, one writer: the page; one reader: the sim)
  /** The writer's next slot: the command it fills, then `commitCommand()` */
  nextCommandSlot(): number {
    return this.load('cmd_write_seq') % SAB_CMD_SLOTS;
  }

  commitCommand(): number {
    const seq = this.bump('cmd_write_seq');
    this.wake();
    return seq;
  }

  /** Commands written and not yet read (the sim folds all but the newest when more than one is waiting) */
  pendingCommands(): number {
    return (this.load('cmd_write_seq') - this.load('cmd_read_seq')) >>> 0;
  }

  /** The newest command's slot; marks every command up to it read */
  takeLatestCommand(): number {
    const w = this.load('cmd_write_seq');
    this.store('cmd_read_seq', w);
    return (w - 1 + SAB_CMD_SLOTS) % SAB_CMD_SLOTS;
  }

  // -- FFB ring (SPSC: the sim pushes, the FFB writer drains). Indices run free as u32 and wrap; the slot is idx % 256
  ffbCount(): number {
    return (this.load('ffb_write_idx') - this.load('ffb_read_idx')) >>> 0;
  }

  /** One sample in; false (and nothing written) when the ring is full */
  ffbPush(sample: number): boolean {
    const w = this.load('ffb_write_idx');
    if (((w - this.load('ffb_read_idx')) >>> 0) >= FFB_RING_LEN) return false;
    this.ffb[w % FFB_RING_LEN] = sample;
    this.store('ffb_write_idx', (w + 1) >>> 0);
    return true;
  }

  /** Every waiting sample (oldest first) into `out` up to its length; returns how many */
  ffbDrain(out: Float32Array): number {
    const r = this.load('ffb_read_idx');
    const n = Math.min(out.length, (this.load('ffb_write_idx') - r) >>> 0);
    for (let k = 0; k < n; k++) out[k] = this.ffb[((r + k) >>> 0) % FFB_RING_LEN];
    this.store('ffb_read_idx', (r + n) >>> 0);
    return n;
  }
}

// ---- sidecar WebSocket frames
// A binary message: a 16-byte header, then the payload: raw struct images, little-endian, exactly as they sit in the
// shared buffer, so the native sidecar and the worker share one encoding. Not in the layout fingerprint. abi.rs mirrors
// it (`encode_ws_frame`, `decode_ws_frame`), checked against wire bytes from this file; changing it bumps
// WS_FRAME_VERSION on both sides.
//
//   off size  field
//     0   4   magic (ABI_MAGIC, little-endian u32)
//     4   2   abi_version (u16)
//     6   1   kind (WS_FRAME_KIND)
//     7   1   frame version (WS_FRAME_VERSION)
//     8   4   seq (u32)
//    12   4   payload_len (u32, bytes)

export const WS_FRAME_HEADER_BYTES = 16;
export const WS_FRAME_VERSION = 1;
export const WS_FRAME_KIND = {
  /** One InputCommand (128 B) */
  INPUT: 1,
  /** `car_count` CarPoseFrames (192 B each) */
  POSES: 2,
  /** One HudFrame (1536 B) */
  HUD: 3,
  /** One TrackSectorFluxBuffer (2112 B) */
  FLUX: 4,
  /** f32 FFB samples, oldest first */
  FFB: 5,
  /**
   * One FieldFrame (1216 B), sidecar to page, sent after the POSES frame of the same step batch. `seq` and `pose_seq`
   * in it are the page's to stamp (the field section's next sequence, the pose publish just before): the sidecar
   * may leave them 0. The header's seq is the sidecar's own frame count
   */
  FIELD: 6,
  /**
   * One FieldCommand (192 B), page to sidecar, sent once per command the page commits (`seq == seq_end`, never 0).
   * The sidecar copies it into its image's FieldCommand before the next batch; the world latches a new seq only.
   * The header's seq is the command's seq
   */
  FIELD_CMD: 7,
} as const;
export type WsFrameKind = (typeof WS_FRAME_KIND)[keyof typeof WS_FRAME_KIND];

const PAYLOAD_STRIDE: Record<WsFrameKind, number> = { 1: InputCommand.size, 2: CarPoseFrame.size, 3: HudFrame.size, 4: TrackSectorFluxBuffer.size, 5: 4, 6: FieldFrame.size, 7: FieldCommand.size };
const PAYLOAD_MAX: Record<WsFrameKind, number> = { 1: InputCommand.size, 2: CarPoseFrame.size * MAX_GRID_CARS, 3: HudFrame.size, 4: TrackSectorFluxBuffer.size, 5: FFB_RING_LEN * 4, 6: FieldFrame.size, 7: FieldCommand.size };

export interface WsFrameHeader {
  kind: number;
  seq: number;
  payloadLen: number;
  /** Byte offset of the payload in the decoded message */
  payloadOffset: number;
}

/**
 * Writes a frame into `out` at `outOffset`: header, then `payloadLen` bytes copied from `src` at `srcOffset` (a
 * section of the shared buffer). Returns the frame's length. No allocation beyond two byte views
 */
export function encodeWsFrame(out: AbiBuffer, outOffset: number, kind: WsFrameKind, seq: number, src: AbiBuffer, srcOffset: number, payloadLen: number): number {
  if (payloadLen % PAYLOAD_STRIDE[kind] !== 0 || payloadLen > PAYLOAD_MAX[kind]) throw new RangeError(`frame kind ${kind}: bad payload length ${payloadLen}`);
  const total = WS_FRAME_HEADER_BYTES + payloadLen;
  if (outOffset + total > out.byteLength || srcOffset + payloadLen > src.byteLength) throw new RangeError('frame overruns its buffer');
  const dv = new DataView(out, outOffset, WS_FRAME_HEADER_BYTES);
  dv.setUint32(0, ABI_MAGIC, true);
  dv.setUint16(4, ABI_VERSION, true);
  dv.setUint8(6, kind);
  dv.setUint8(7, WS_FRAME_VERSION);
  dv.setUint32(8, seq >>> 0, true);
  dv.setUint32(12, payloadLen, true);
  new Uint8Array(out, outOffset + WS_FRAME_HEADER_BYTES, payloadLen).set(new Uint8Array(src, srcOffset, payloadLen));
  return total;
}

/** Reads a frame's header into `out`; throws on a frame from another ABI, an unknown kind or a bad length */
export function decodeWsFrame(msg: AbiBuffer | ArrayBufferView, out: WsFrameHeader): WsFrameHeader {
  const dv = ArrayBuffer.isView(msg) ? new DataView(msg.buffer, msg.byteOffset, msg.byteLength) : new DataView(msg);
  if (dv.byteLength < WS_FRAME_HEADER_BYTES) throw new RangeError('frame shorter than its header');
  if (dv.getUint32(0, true) !== ABI_MAGIC) throw new TypeError('frame magic is not LCV4');
  if (dv.getUint16(4, true) !== ABI_VERSION) throw new TypeError(`frame ABI version ${dv.getUint16(4, true)}, want ${ABI_VERSION}`);
  if (dv.getUint8(7) !== WS_FRAME_VERSION) throw new TypeError(`frame version ${dv.getUint8(7)}, want ${WS_FRAME_VERSION}`);
  const kind = dv.getUint8(6) as WsFrameKind;
  if (!(kind in PAYLOAD_STRIDE)) throw new TypeError(`unknown frame kind ${kind}`);
  const len = dv.getUint32(12, true);
  if (len % PAYLOAD_STRIDE[kind] !== 0 || len > PAYLOAD_MAX[kind] || WS_FRAME_HEADER_BYTES + len !== dv.byteLength) throw new RangeError(`frame kind ${kind}: bad payload length ${len}`);
  out.kind = kind;
  out.seq = dv.getUint32(8, true);
  out.payloadLen = len;
  out.payloadOffset = (ArrayBuffer.isView(msg) ? msg.byteOffset : 0) + WS_FRAME_HEADER_BYTES;
  return out;
}
