//! Shared binary ABI between the Rust sim (WASM worker or native sidecar) and the
//! TypeScript side. Every struct is `#[repr(C)]` with explicit padding only; the
//! sizes, alignments and field offsets are asserted at compile time, and the
//! contiguity check proves there is no implicit padding.
//!
//! [`layout_fingerprint_text`] prints the layout in a canonical text form whose
//! SHA-256 ([`layout_fingerprint_sha256`]) the TypeScript mirror must reproduce.
//! Format, one line each, `\n`-terminated, in this order:
//!
//! ```text
//! lc-sim-abi v1
//! const <NAME>=<value>            u32/usize as decimal, f64 as f64:<16 hex digits of bits>
//! struct <Name> size=<n> align=<n>
//! field <Name>.<field> off=<n> size=<n> kind=<scalar or struct name> count=<elements>
//! end
//! ```
//!
//! `kind`/`count` flatten nested arrays: `[[f32; 3]; 4]` is `kind=f32 count=12`,
//! `[RadarEntry; 20]` is `kind=RadarEntry count=20`. Structs appear in dependency
//! order (entries before the structs that hold them), `SimSharedBuffer` last.

use sha2::{Digest, Sha256};

/// `"LCV4"` read as a big-endian `u32`.
pub const ABI_MAGIC: u32 = 0x4C43_5634;
/// Bumped on any layout change.
pub const ABI_VERSION: u32 = 1;
/// Grid cap.
pub const MAX_GRID_CARS: usize = 20;
/// Track sectors in [`TrackSectorFluxBuffer`].
pub const TRACK_FLUX_SECTORS: usize = 64;
/// Outer fixed step, seconds (500 Hz).
pub const FIXED_DT_S: f64 = 0.002;
/// Player-car substeps per fixed step (2 kHz).
pub const PLAYER_SUBSTEPS: u32 = 4;
/// AI substeps per fixed step on Web WASM (1 kHz).
pub const WEB_AI_SUBSTEPS: u32 = 2;
/// Radar entries in [`HudFrame`].
pub const HUD_RADAR_ENTRIES: usize = MAX_GRID_CARS;
/// Input command slots (double buffer).
pub const SAB_CMD_SLOTS: usize = 2;
/// Pose frame slots (triple buffer).
pub const SAB_POSE_SLOTS: usize = 3;
/// HUD frame slots (triple buffer).
pub const SAB_HUD_SLOTS: usize = 3;
/// Track flux slots (triple buffer).
pub const SAB_FLUX_SLOTS: usize = 3;
/// FFB ring length (`f32` samples).
pub const FFB_RING_LEN: usize = 256;

/// Byte offset of [`SimSharedHeader`] in the SAB.
pub const SAB_HEADER_OFFSET: usize = 0;
/// Byte offset of the [`InputCommand`] slots.
pub const SAB_CMD_OFFSET: usize = 64;
/// Byte offset of the [`CarPoseFrame`] slots (`[slot][car]`).
pub const SAB_POSES_OFFSET: usize = 320;
/// Byte offset of the [`HudFrame`] slots.
pub const SAB_HUD_OFFSET: usize = 11_840;
/// Byte offset of the [`TrackSectorFluxBuffer`] slots.
pub const SAB_FLUX_OFFSET: usize = 16_448;
/// Byte offset of the FFB ring.
pub const SAB_FFB_RING_OFFSET: usize = 22_784;
/// Total SAB size in bytes.
pub const SAB_TOTAL_BYTES: usize = 23_808;

/// One field of an ABI struct, as recorded for the layout fingerprint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AbiField {
    /// Field name.
    pub name: &'static str,
    /// Byte offset in the struct.
    pub offset: usize,
    /// Byte size.
    pub size: usize,
    /// Scalar type or struct name of the innermost element.
    pub kind: &'static str,
    /// Element count after flattening arrays.
    pub count: usize,
}

/// A type that can appear in an ABI field.
pub trait AbiType {
    /// Scalar type name or struct name of the innermost element.
    const KIND: &'static str;
    /// Number of innermost elements.
    const COUNT: usize;
}

/// An ABI struct with its recorded field table.
pub trait AbiStruct: AbiType + Sized {
    /// Struct name.
    const NAME: &'static str;
    /// Fields in declaration (= offset) order.
    const FIELDS: &'static [AbiField];
}

macro_rules! abi_scalar {
    ($($t:ty),*) => {$(
        impl AbiType for $t {
            const KIND: &'static str = stringify!($t);
            const COUNT: usize = 1;
        }
    )*};
}
abi_scalar!(u8, i8, u16, u32, u64, f32, f64);

impl<T: AbiType, const N: usize> AbiType for [T; N] {
    const KIND: &'static str = T::KIND;
    const COUNT: usize = T::COUNT * N;
}

/// Panics (at compile time when called in a const) unless the fields tile
/// `0..size` exactly, i.e. the struct has no implicit padding.
const fn assert_contiguous(fields: &[AbiField], size: usize) {
    let mut cursor = 0;
    let mut i = 0;
    while i < fields.len() {
        assert!(fields[i].offset == cursor, "implicit padding or overlap");
        cursor += fields[i].size;
        i += 1;
    }
    assert!(cursor == size, "implicit tail padding");
}

/// Defines an ABI struct from one field list: the struct itself, its field table
/// (from the real `offset_of!`/`size_of`), and compile-time asserts of size,
/// alignment, each expected offset and contiguity.
macro_rules! abi_struct {
    (
        $(#[$meta:meta])*
        pub struct $name:ident (size = $size:literal, align = $align:literal) {
            $( $(#[$fmeta:meta])* $field:ident : $ty:ty = $off:literal ),* $(,)?
        }
    ) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug)]
        pub struct $name {
            $( $(#[$fmeta])* pub $field: $ty, )*
        }

        impl AbiType for $name {
            const KIND: &'static str = stringify!($name);
            const COUNT: usize = 1;
        }

        impl AbiStruct for $name {
            const NAME: &'static str = stringify!($name);
            const FIELDS: &'static [AbiField] = &[$(
                AbiField {
                    name: stringify!($field),
                    offset: core::mem::offset_of!($name, $field),
                    size: core::mem::size_of::<$ty>(),
                    kind: <$ty as AbiType>::KIND,
                    count: <$ty as AbiType>::COUNT,
                },
            )*];
        }

        const _: () = {
            assert!(core::mem::size_of::<$name>() == $size);
            assert!(core::mem::align_of::<$name>() == $align);
            $( assert!(core::mem::offset_of!($name, $field) == $off); )*
            assert_contiguous(<$name as AbiStruct>::FIELDS, $size);
        };
    };
}

abi_struct! {
    /// SAB header: magic, version, and the sequence/index words for each lock-free
    /// buffer. Written with `Atomics` on the TS side.
    #[repr(C, align(64))]
    pub struct SimSharedHeader (size = 64, align = 64) {
        /// [`ABI_MAGIC`].
        abi_magic: u32 = 0,
        /// [`ABI_VERSION`].
        abi_version: u32 = 4,
        /// Front pose slot.
        pose_front_idx: u32 = 8,
        /// Pose publish sequence.
        pose_seq: u32 = 12,
        /// Front HUD slot.
        hud_front_idx: u32 = 16,
        /// HUD publish sequence.
        hud_seq: u32 = 20,
        /// Front flux slot.
        flux_front_idx: u32 = 24,
        /// Flux publish sequence.
        flux_seq: u32 = 28,
        /// Input commands written.
        cmd_write_seq: u32 = 32,
        /// Input commands consumed.
        cmd_read_seq: u32 = 36,
        /// FFB ring write index.
        ffb_write_idx: u32 = 40,
        /// FFB ring read index.
        ffb_read_idx: u32 = 44,
        /// `Atomics.wait`/`notify` word.
        wake_word: u32 = 48,
        /// Padding.
        _pad: [u32; 3] = 52,
    }
}

abi_struct! {
    /// One frame of driver input.
    #[repr(C, align(64))]
    pub struct InputCommand (size = 128, align = 64) {
        /// Command sequence.
        seq: u32 = 0,
        /// Input flag bits.
        flags: u32 = 4,
        /// Wall clock, ms.
        wall_ms: f64 = 8,
        /// Render frame delta, s.
        frame_dt_s: f64 = 16,
        /// 0..1.
        throttle: f32 = 24,
        /// 0..1.
        brake: f32 = 28,
        /// −1..1.
        steer: f32 = 32,
        /// 0..1.
        clutch: f32 = 36,
        /// 0..1.
        handbrake: f32 = 40,
        /// Digital steer left, 0..1.
        steer_left: f32 = 44,
        /// Digital steer right, 0..1.
        steer_right: f32 = 48,
        /// Gamepad steer, −1..1.
        pad_steer: f32 = 52,
        /// Keyboard steer, −1..1.
        kb_steer: f32 = 56,
        /// Wheel rim rotation, degrees.
        rim_deg: f32 = 60,
        /// FFB device delta, s.
        ffb_dt_s: f32 = 64,
        /// Render frames folded into this command.
        folded_frames: u32 = 68,
        /// Race-control flag bits.
        rc_flags: u32 = 72,
        /// Target car.
        car_id: u32 = 76,
        /// Padding.
        _pad: [u8; 48] = 80,
    }
}

abi_struct! {
    /// Render pose of one car.
    #[repr(C, align(64))]
    pub struct CarPoseFrame (size = 192, align = 64) {
        /// World position, m.
        pos: [f64; 3] = 0,
        /// Orientation `[x, y, z, w]`.
        quat: [f64; 4] = 24,
        /// World velocity, m/s.
        vel: [f32; 3] = 56,
        /// rad/s.
        yaw_rate: f32 = 68,
        /// Road-wheel steer, rad.
        steer_angle: f32 = 72,
        /// km/h.
        speed_kmh: f32 = 76,
        /// Distance along the track, m.
        track_s: f32 = 80,
        /// Engine rpm.
        rpm: f32 = 84,
        /// 0..1.
        throttle: f32 = 88,
        /// 0..1.
        brake: f32 = 92,
        /// Wheel spin angle, rad (FL, FR, RL, RR).
        wheel_spin_rad: [f32; 4] = 96,
        /// Hub height, m.
        wheel_hub_y: [f32; 4] = 112,
        /// Normalised combined slip.
        wheel_slip_norm: [f32; 4] = 128,
        /// Water thrown per wheel.
        wheel_water_flux: [f32; 4] = 144,
        /// °C.
        brake_disc_temp_c: [f32; 4] = 160,
        /// Grid index.
        car_index: u16 = 176,
        /// −1 reverse, 0 neutral, 1.. forward.
        gear: i8 = 178,
        /// Active aero mode.
        active_aero_mode: u8 = 179,
        /// Surface code under each wheel.
        surface_codes: [u8; 4] = 180,
        /// Pose flag bits.
        flags: u32 = 184,
        /// Diffuser flow speed, m/s.
        diffuser_vel_ms: f32 = 188,
    }
}

abi_struct! {
    /// One radar blip relative to the player.
    #[repr(C)]
    pub struct RadarEntry (size = 16, align = 4) {
        /// Lateral, m.
        rel_x_m: f32 = 0,
        /// Longitudinal, m.
        rel_z_m: f32 = 4,
        /// Relative yaw, rad.
        rel_yaw_rad: f32 = 8,
        /// Flag bits and position.
        flags_and_pos: u32 = 12,
    }
}

abi_struct! {
    /// Everything the 60 Hz zero-React driving HUD reads.
    #[repr(C, align(64))]
    pub struct HudFrame (size = 1536, align = 64) {
        /// [`ABI_MAGIC`].
        abi_magic: u32 = 0,
        /// [`ABI_VERSION`].
        abi_version: u32 = 4,
        /// Sim tick.
        tick_seq: u32 = 8,
        /// Session epoch.
        epoch: u32 = 12,
        /// s.
        sim_time_s: f64 = 16,
        /// ms.
        wall_ms: f64 = 24,
        /// ms.
        current_lap_ms: f64 = 32,
        /// ms.
        last_lap_ms: f64 = 40,
        /// ms.
        best_lap_ms: f64 = 48,
        /// s.
        delta_best_s: f64 = 56,
        /// km/h.
        speed_kmh: f32 = 64,
        /// rpm.
        rpm: f32 = 68,
        /// rpm.
        redline_rpm: f32 = 72,
        /// rpm.
        shift_rpm: f32 = 76,
        /// 0..1.
        throttle: f32 = 80,
        /// 0..1.
        brake: f32 = 84,
        /// 0..1.
        clutch: f32 = 88,
        /// −1..1.
        steer_norm: f32 = 92,
        /// g.
        lat_g: f32 = 96,
        /// g.
        lon_g: f32 = 100,
        /// g.
        vert_g: f32 = 104,
        /// rad/s.
        yaw_rate_rad_s: f32 = 108,
        /// rad.
        pitch_rad: f32 = 112,
        /// rad.
        roll_rad: f32 = 116,
        /// m.
        ride_height_front_m: f32 = 120,
        /// m.
        ride_height_rear_m: f32 = 124,
        /// N·m.
        rack_torque_nm: f32 = 128,
        /// −1..1.
        ffb_norm: f32 = 132,
        /// kg.
        fuel_kg: f32 = 136,
        /// kg.
        fuel_capacity_kg: f32 = 140,
        /// J.
        ers_energy_j: f32 = 144,
        /// J.
        ers_capacity_j: f32 = 148,
        /// kW.
        ers_deploy_kw: f32 = 152,
        /// kW.
        ers_harvest_kw: f32 = 156,
        /// Downforce lost to wake, 0..1.
        wake_df_deficit: f32 = 160,
        /// Cooling lost to wake, 0..1.
        wake_cooling_deficit: f32 = 164,
        /// m.
        track_s_m: f32 = 168,
        /// m.
        lateral_offset_m: f32 = 172,
        /// −1 reverse, 0 neutral, 1.. forward.
        gear: i8 = 176,
        /// Active aero mode.
        active_aero_mode: u8 = 177,
        /// ERS mode.
        ers_mode: u8 = 178,
        /// Overtake state.
        overtake_state: u8 = 179,
        /// Laps completed.
        lap_count: u16 = 180,
        /// 1-based.
        race_pos: u8 = 182,
        /// Cars in race.
        race_total: u8 = 183,
        /// Flag bits.
        flag_bits: u32 = 184,
        /// Valid-sector bits.
        sector_times_ms_valid: u32 = 188,
        /// ms.
        sector_times_ms: [f32; 3] = 192,
        /// ms.
        best_sector_times_ms: [f32; 3] = 204,
        /// s.
        gap_ahead_s: f32 = 216,
        /// s.
        gap_behind_s: f32 = 220,
        /// s.
        gap_leader_s: f32 = 224,
        /// s.
        penalty_s: f32 = 228,
        /// mm.
        water_depth_mm: f32 = 232,
        /// °C.
        ambient_temp_c: f32 = 236,
        /// °C.
        track_temp_c: f32 = 240,
        /// rad.
        chassis_twist_rad: f32 = 244,
        /// DRS / active-aero queue bits.
        drs_or_aero_queue: u32 = 248,
        /// Padding.
        _pad_sec: u32 = 252,
        /// °C, `[corner][inner, mid, outer]`.
        tyre_surface_temp_c: [[f32; 3]; 4] = 256,
        /// °C, `[corner][inner, mid, outer]`.
        tyre_bulk_temp_c: [[f32; 3]; 4] = 304,
        /// °C.
        tyre_carcass_temp_c: [f32; 4] = 352,
        /// °C.
        tyre_gas_temp_c: [f32; 4] = 368,
        /// kPa.
        tyre_pressure_kpa: [f32; 4] = 384,
        /// °C.
        rim_temp_c: [f32; 4] = 400,
        /// °C.
        brake_disc_temp_c: [f32; 4] = 416,
        /// °C.
        brake_pad_temp_c: [f32; 4] = 432,
        /// 0..1.
        tyre_wear: [f32; 4] = 448,
        /// 0..1.
        tyre_graining: [f32; 4] = 464,
        /// 0..1.
        tyre_blistering: [f32; 4] = 480,
        /// mm.
        flat_spot_amp_mm: [f32; 4] = 496,
        /// m.
        pneumatic_trail_m: [f32; 4] = 512,
        /// Longitudinal slip ratio.
        slip_ratio: [f32; 4] = 528,
        /// rad.
        slip_angle_rad: [f32; 4] = 544,
        /// N.
        normal_load_n: [f32; 4] = 560,
        /// 0..1.
        hydroplane_lift_frac: [f32; 4] = 576,
        /// rpm.
        wheel_rpm: [f32; 4] = 592,
        /// 0..1.
        lock_share: [f32; 4] = 608,
        /// 0..1.
        marble_pickup: [f32; 4] = 624,
        /// m.
        susp_travel_m: [f32; 4] = 640,
        /// Padding.
        _pad_corners: [u8; 48] = 656,
        /// Nearby cars.
        radar: [RadarEntry; 20] = 704,
        /// Last sim step cost, µs.
        sim_step_us: f32 = 1024,
        /// Physics model version.
        physics_version: u32 = 1028,
        /// Backend mode.
        backend_mode: u32 = 1032,
        /// Cars simulated.
        active_car_count: u32 = 1036,
        /// Low 64 bits of the state hash.
        state_hash_lo: u64 = 1040,
        /// Reserved.
        _reserved: [u8; 488] = 1048,
    }
}

abi_struct! {
    /// Surface state of one track sector.
    #[repr(C)]
    pub struct TrackSectorEntry (size = 32, align = 4) {
        /// 0..1.
        rubber: f32 = 0,
        /// 0..1.
        marbles: f32 = 4,
        /// mm.
        water_depth_mm: f32 = 8,
        /// 0..1.
        drying_ribbon: f32 = 12,
        /// °C.
        temp_delta_c: f32 = 16,
        /// Spray flux.
        spray_flux: f32 = 20,
        /// 0..1.
        dirty_gravel: f32 = 24,
        /// Padding.
        _pad: f32 = 28,
    }
}

abi_struct! {
    /// Track surface flux for every sector.
    #[repr(C, align(64))]
    pub struct TrackSectorFluxBuffer (size = 2112, align = 64) {
        /// Publish sequence.
        seq: u32 = 0,
        /// Sectors in use (≤ [`TRACK_FLUX_SECTORS`]).
        sector_count: u32 = 4,
        /// m.
        track_length_m: f32 = 8,
        /// 0..1.
        rain_intensity: f32 = 12,
        /// °C.
        ambient_temp_c: f32 = 16,
        /// °C.
        base_track_temp_c: f32 = 20,
        /// m/s, world XZ.
        wind_xz_ms: [f32; 2] = 24,
        /// Padding.
        _pad: [u8; 32] = 32,
        /// Sectors.
        sectors: [TrackSectorEntry; 64] = 64,
    }
}

abi_struct! {
    /// The whole `SharedArrayBuffer`, as one struct so the section offsets are
    /// checked by the compiler too.
    #[repr(C, align(64))]
    pub struct SimSharedBuffer (size = 23808, align = 64) {
        /// Header.
        header: SimSharedHeader = 0,
        /// Input command double buffer.
        cmd: [InputCommand; 2] = 64,
        /// Pose triple buffer, `[slot][car]`.
        poses: [[CarPoseFrame; 20]; 3] = 320,
        /// HUD triple buffer.
        hud: [HudFrame; 3] = 11840,
        /// Track flux triple buffer.
        flux: [TrackSectorFluxBuffer; 3] = 16448,
        /// FFB torque samples.
        ffb_ring: [f32; 256] = 22784,
    }
}

const _: () = {
    use core::mem::{offset_of, size_of};
    assert!(offset_of!(SimSharedBuffer, header) == SAB_HEADER_OFFSET);
    assert!(offset_of!(SimSharedBuffer, cmd) == SAB_CMD_OFFSET);
    assert!(offset_of!(SimSharedBuffer, poses) == SAB_POSES_OFFSET);
    assert!(offset_of!(SimSharedBuffer, hud) == SAB_HUD_OFFSET);
    assert!(offset_of!(SimSharedBuffer, flux) == SAB_FLUX_OFFSET);
    assert!(offset_of!(SimSharedBuffer, ffb_ring) == SAB_FFB_RING_OFFSET);
    assert!(size_of::<SimSharedBuffer>() == SAB_TOTAL_BYTES);
    assert!(size_of::<[InputCommand; SAB_CMD_SLOTS]>() == 256);
    assert!(size_of::<[[CarPoseFrame; MAX_GRID_CARS]; SAB_POSE_SLOTS]>() == 11_520);
    assert!(size_of::<[HudFrame; SAB_HUD_SLOTS]>() == 4_608);
    assert!(size_of::<[TrackSectorFluxBuffer; SAB_FLUX_SLOTS]>() == 6_336);
    assert!(size_of::<[f32; FFB_RING_LEN]>() == 1_024);
    assert!(size_of::<[RadarEntry; HUD_RADAR_ENTRIES]>() == 320);
    assert!(size_of::<[TrackSectorEntry; TRACK_FLUX_SECTORS]>() == 2_048);
};

fn push_struct<S: AbiStruct>(out: &mut String) {
    use core::fmt::Write as _;
    let _ = writeln!(
        out,
        "struct {} size={} align={}",
        S::NAME,
        core::mem::size_of::<S>(),
        core::mem::align_of::<S>()
    );
    for f in S::FIELDS {
        let _ = writeln!(
            out,
            "field {}.{} off={} size={} kind={} count={}",
            S::NAME,
            f.name,
            f.offset,
            f.size,
            f.kind,
            f.count
        );
    }
}

/// Canonical layout text (format in the module docs).
#[must_use]
pub fn layout_fingerprint_text() -> String {
    use core::fmt::Write as _;
    let mut out = String::from("lc-sim-abi v1\n");
    let consts: [(&str, usize); 19] = [
        ("ABI_MAGIC", ABI_MAGIC as usize),
        ("ABI_VERSION", ABI_VERSION as usize),
        ("MAX_GRID_CARS", MAX_GRID_CARS),
        ("TRACK_FLUX_SECTORS", TRACK_FLUX_SECTORS),
        ("PLAYER_SUBSTEPS", PLAYER_SUBSTEPS as usize),
        ("WEB_AI_SUBSTEPS", WEB_AI_SUBSTEPS as usize),
        ("HUD_RADAR_ENTRIES", HUD_RADAR_ENTRIES),
        ("SAB_CMD_SLOTS", SAB_CMD_SLOTS),
        ("SAB_POSE_SLOTS", SAB_POSE_SLOTS),
        ("SAB_HUD_SLOTS", SAB_HUD_SLOTS),
        ("SAB_FLUX_SLOTS", SAB_FLUX_SLOTS),
        ("FFB_RING_LEN", FFB_RING_LEN),
        ("SAB_HEADER_OFFSET", SAB_HEADER_OFFSET),
        ("SAB_CMD_OFFSET", SAB_CMD_OFFSET),
        ("SAB_POSES_OFFSET", SAB_POSES_OFFSET),
        ("SAB_HUD_OFFSET", SAB_HUD_OFFSET),
        ("SAB_FLUX_OFFSET", SAB_FLUX_OFFSET),
        ("SAB_FFB_RING_OFFSET", SAB_FFB_RING_OFFSET),
        ("SAB_TOTAL_BYTES", SAB_TOTAL_BYTES),
    ];
    for (name, v) in consts {
        let _ = writeln!(out, "const {name}={v}");
    }
    let _ = writeln!(out, "const FIXED_DT_S=f64:{:016x}", FIXED_DT_S.to_bits());
    push_struct::<SimSharedHeader>(&mut out);
    push_struct::<InputCommand>(&mut out);
    push_struct::<CarPoseFrame>(&mut out);
    push_struct::<RadarEntry>(&mut out);
    push_struct::<HudFrame>(&mut out);
    push_struct::<TrackSectorEntry>(&mut out);
    push_struct::<TrackSectorFluxBuffer>(&mut out);
    push_struct::<SimSharedBuffer>(&mut out);
    out.push_str("end\n");
    out
}

/// SHA-256 of [`layout_fingerprint_text`].
#[must_use]
pub fn layout_fingerprint_sha256() -> [u8; 32] {
    Sha256::digest(layout_fingerprint_text().as_bytes()).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(b: &[u8]) -> String {
        use core::fmt::Write as _;
        b.iter().fold(String::new(), |mut s, x| {
            let _ = write!(s, "{x:02x}");
            s
        })
    }

    /// Pinned so any layout change is a deliberate, reviewed edit (and an
    /// [`ABI_VERSION`] bump). NEON-ARCH cross-checks this hash against the TS mirror.
    const PINNED_LAYOUT_SHA256: &str = "5463375fb97ca9880bb57d64cf5bb63dfd2f05aa875bde29f539148e3a601f26";

    #[test]
    fn layout_fingerprint() {
        let text = layout_fingerprint_text();
        let sha = hex(&layout_fingerprint_sha256());
        println!("---- lc-sim ABI layout fingerprint text ----\n{text}---- end ----");
        println!("abi_layout_sha256={sha} bytes={}", text.len());
        assert_eq!(sha, PINNED_LAYOUT_SHA256);
    }

    #[test]
    fn section_sizes() {
        use core::mem::{align_of, size_of};
        let rows = [
            ("SimSharedHeader", size_of::<SimSharedHeader>(), align_of::<SimSharedHeader>()),
            ("InputCommand", size_of::<InputCommand>(), align_of::<InputCommand>()),
            ("CarPoseFrame", size_of::<CarPoseFrame>(), align_of::<CarPoseFrame>()),
            ("RadarEntry", size_of::<RadarEntry>(), align_of::<RadarEntry>()),
            ("HudFrame", size_of::<HudFrame>(), align_of::<HudFrame>()),
            ("TrackSectorEntry", size_of::<TrackSectorEntry>(), align_of::<TrackSectorEntry>()),
            ("TrackSectorFluxBuffer", size_of::<TrackSectorFluxBuffer>(), align_of::<TrackSectorFluxBuffer>()),
            ("SimSharedBuffer", size_of::<SimSharedBuffer>(), align_of::<SimSharedBuffer>()),
        ];
        for (n, s, a) in rows {
            println!("abi_struct {n} size={s} align={a}");
        }
        for f in SimSharedBuffer::FIELDS {
            println!("sab_section {} off={} size={} kind={} count={}", f.name, f.offset, f.size, f.kind, f.count);
        }
        assert_eq!(size_of::<SimSharedBuffer>(), 23_808);
    }
}
