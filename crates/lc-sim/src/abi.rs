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
/// Bumped when a reader of the previous version would misread the buffer: an existing field moved, resized, retyped
/// or given a new meaning, or one removed. Taking reserved bytes for a new field, with every existing field left as it
/// was, is a compatible addition and keeps the version (an older reader still reads all it knew); the layout
/// fingerprint ([`layout_fingerprint_sha256`]) moves with any change, so both sides still agree on the exact layout.
pub const ABI_VERSION: u32 = 2;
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
/// Field frame slots (triple buffer).
pub const SAB_FIELD_SLOTS: usize = 3;
/// Contacts kept in a [`FieldFrame`]'s ring.
pub const FIELD_INCIDENTS: usize = 32;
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
/// Byte offset of the [`FieldFrame`] slots.
pub const SAB_FIELD_OFFSET: usize = 23_808;
/// Byte offset of the [`FieldCommand`] (one: the page writes it, the sim latches it between step batches).
pub const SAB_FIELD_CMD_OFFSET: usize = 27_456;
/// Total SAB size in bytes.
pub const SAB_TOTAL_BYTES: usize = 27_648;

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

/// A type with a little-endian byte image in the shared buffer: scalars as `to_le_bytes`, arrays element after
/// element, structs field by field at their offsets. Safe code only, so the WASM worker and the native sidecar
/// read and write the buffer the same way on any host.
pub trait AbiLe: Sized {
    /// Writes the image over the front of `out` (which must hold it).
    fn write_le(&self, out: &mut [u8]);
    /// Reads the image from the front of `bytes` (which must hold it).
    fn read_le(bytes: &[u8]) -> Self;
}

macro_rules! abi_le_scalar {
    ($($t:ty),*) => {$(
        impl AbiLe for $t {
            fn write_le(&self, out: &mut [u8]) {
                out[..core::mem::size_of::<$t>()].copy_from_slice(&self.to_le_bytes());
            }
            fn read_le(bytes: &[u8]) -> Self {
                let mut b = [0u8; core::mem::size_of::<$t>()];
                b.copy_from_slice(&bytes[..core::mem::size_of::<$t>()]);
                <$t>::from_le_bytes(b)
            }
        }
    )*};
}
abi_le_scalar!(u8, i8, u16, u32, u64, f32, f64);

impl<T: AbiLe, const N: usize> AbiLe for [T; N] {
    fn write_le(&self, out: &mut [u8]) {
        let stride = core::mem::size_of::<T>();
        for (i, x) in self.iter().enumerate() {
            x.write_le(&mut out[i * stride..]);
        }
    }
    fn read_le(bytes: &[u8]) -> Self {
        let stride = core::mem::size_of::<T>();
        core::array::from_fn(|i| T::read_le(&bytes[i * stride..]))
    }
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

        impl AbiLe for $name {
            fn write_le(&self, out: &mut [u8]) {
                $( AbiLe::write_le(&self.$field, &mut out[$off..]); )*
            }
            fn read_le(bytes: &[u8]) -> Self {
                Self { $( $field: <$ty as AbiLe>::read_le(&bytes[$off..]), )* }
            }
        }

        impl $name {
            /// Bytes of the struct's image.
            pub const SIZE: usize = $size;

            /// The struct read from the front of `bytes`, little-endian, field by field.
            ///
            /// # Panics
            /// When `bytes` is shorter than [`Self::SIZE`].
            #[must_use]
            pub fn read_le(bytes: &[u8]) -> Self {
                <Self as AbiLe>::read_le(&bytes[..$size])
            }

            /// The struct written over the front of `out`, little-endian, field by field (padding included).
            ///
            /// # Panics
            /// When `out` is shorter than [`Self::SIZE`].
            pub fn write_le(&self, out: &mut [u8]) {
                <Self as AbiLe>::write_le(self, &mut out[..$size]);
            }

            /// Every byte zero.
            #[must_use]
            pub fn zeroed() -> Self {
                <Self as AbiLe>::read_le(&[0u8; $size])
            }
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
        /// Front field slot.
        field_front_idx: u32 = 52,
        /// Field publish sequence.
        field_seq: u32 = 56,
        /// Padding.
        _pad: u32 = 60,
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
    ///
    /// Every per-wheel `[_; 4]` array is in the vehicle's wheel order `[FL, FR, RL, RR]`: index 0 and 2 are the
    /// left wheels (`wheels[i].is_left`, `i % 2 == 0`, body +x) and 0, 1 the fronts (`i < 2`).
    #[repr(C, align(64))]
    pub struct CarPoseFrame (size = 192, align = 64) {
        /// World position of the model origin, m: the centre of mass less `cg_height` along the body's up axis
        /// (`Vehicle::model_position`), so a renderer places the body mesh without knowing the CG height.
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
        /// Hub height, m (FL, FR, RL, RR).
        wheel_hub_y: [f32; 4] = 112,
        /// Normalised combined slip (FL, FR, RL, RR).
        wheel_slip_norm: [f32; 4] = 128,
        /// Water thrown per wheel (FL, FR, RL, RR).
        wheel_water_flux: [f32; 4] = 144,
        /// Brake disc surface, °C (FL, FR, RL, RR).
        brake_disc_temp_c: [f32; 4] = 160,
        /// Grid index.
        car_index: u16 = 176,
        /// −1 reverse, 0 neutral, 1.. forward.
        gear: i8 = 178,
        /// Active aero mode.
        active_aero_mode: u8 = 179,
        /// Surface code under each wheel (FL, FR, RL, RR).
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
        /// rad, world frame: the body's pitch, its forward axis below the horizontal; positive nose down.
        pitch_rad: f32 = 112,
        /// rad, world frame: the body's roll, its left side above the horizontal; positive left side up (rolled toward
        /// the right, as in a left-hand corner).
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
        // Every per-corner array from here to `susp_travel_m` is in the wheel order `[FL, FR, RL, RR]`
        // (index 0 and 2 are the left wheels, `wheels[i].is_left`).
        /// °C, `[corner][inner, mid, outer]`, corners FL, FR, RL, RR.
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
        /// The grip the braking guide allows for on this car's tyres (1: a nominal tyre; on a wet road with the wet
        /// rubber's temperature term). Read by the page's guide alone; 0: not sent.
        guide_grip: f32 = 656,
        /// Padding.
        _pad_corners: [u8; 44] = 660,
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
        /// rad, road frame: the body's pitch against the road under it (the mean of the two axles' ground normals), the
        /// slope taken out; positive nose down, as `pitch_rad`.
        road_pitch_rad: f32 = 1048,
        /// rad, road frame: the body's roll against the same road normal, the banking taken out; positive left side up
        /// (rolled toward the right), as `roll_rad`.
        road_roll_rad: f32 = 1052,
        /// °C, `[corner][inner, mid, outer]` as `tyre_surface_temp_c`: each strip's tread bulk under the surface, the
        /// temperature grip reads with the surface's (`band_carcass_temps_c`; V4's `t_bulk`).
        tyre_grip_carcass_temp_c: [[f32; 3]; 4] = 1056,
        /// 0 as new .. 1 gone: the body's front, rear, left and right (the page's `PlayerDamageStatus`).
        damage_body: [f32; 4] = 1104,
        /// 0 as new .. 1 the wheel gone: each corner's suspension, FR, FL, RR, RL (the damage's own corner order).
        damage_suspension: [f32; 4] = 1120,
        /// 0 as new .. 1 out: the damage overall, as the page's `overall`.
        damage_overall: f32 = 1136,
        /// [`hud_damage_flag`] bits: punctures, the car out, and which way bent front suspension pulls.
        damage_flags: u32 = 1140,
        /// N: the aero's downforce on the front and rear axles (`aero_front_n`, `aero_down_n` less it).
        downforce_n: [f32; 2] = 1144,
        /// N: the aero's drag (`aero_drag_n`).
        drag_n: f32 = 1152,
        /// °C: the engine's coolant (`coolant_temp_c`).
        coolant_temp_c: f32 = 1156,
        /// 0..1: the engine's power share left as the coolant runs hot (`coolant_derate`; 1 at full power).
        power_derate: f32 = 1160,
        /// 0..1: the front's share of the brake as applied this step (`dynamic_brake_bias`).
        brake_bias_front: f32 = 1164,
        /// Times car 0 has been put back after its state blew up or it fell through the world (`recoveries`).
        lost_recoveries: u32 = 1168,
        /// s: car 0's time against a barrier above 2 m/s since it was spawned or placed (the TS car's `wallContactS`).
        wall_contact_s: f32 = 1172,
        /// [`hud_track_limit_flag`] bits: per-wheel off-track (FL, FR, RL, RR) and all-four-off, latched across every
        /// 500 Hz V4 step since the last publish.
        track_limit_flags: u32 = 1176,
        /// m: max inboard tread distance past the track edge per wheel (FL, FR, RL, RR) since the last publish.
        wheel_off_edge_m: [f32; 4] = 1180,
        /// kW: the drivetrain's power out of the gearbox, engine and motor together (`driveshaft_power_w`).
        total_power_kw: f32 = 1196,
        /// J: what is left of the lap's deployment on a car whose lap is capped, as far as the store holds it; −1 on a
        /// car with no cap (under the 2026 rules the lap has none: the whole store is left).
        ers_deploy_left_j: f32 = 1200,
        /// J: what this lap may still recharge under the 2026 rules.
        ers_recharge_left_j: f32 = 1204,
        /// J: that recharge limit; 0 where the car has none, and no reading of what is left.
        ers_recharge_limit_j: f32 = 1208,
        /// °C: each brake disc's core, FL, FR, RL, RR.
        brake_core_temp_c: [f32; 4] = 1212,
        /// Each pad's friction as a share of its best (`mu_factor`), FL, FR, RL, RR.
        brake_pad_mu: [f32; 4] = 1228,
        /// 0 new .. 1 worn out, `[corner][inner, mid, outer]` as `tyre_surface_temp_c`: each tread band's wear
        /// (`tyre_wear` is the three's mean).
        tyre_band_wear: [[f32; 3]; 4] = 1244,
        /// 0..1: each tyre's physical kerb hit level (`read_kerb_hits`), FL, FR, RL, RR.
        wheel_kerb_hit: [f32; 4] = 1292,
        /// Hz: each side's physical kerb hit rate (`read_kerb_hits`), [left, right].
        kerb_hit_hz: [f32; 2] = 1308,
        /// Reserved.
        _reserved: [u8; 220] = 1316,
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
    /// One grid place's race status in a [`FieldFrame`] (an empty place all zero).
    #[repr(C)]
    pub struct CarStatusEntry (size = 32, align = 4) {
        /// kg.
        fuel_kg: f32 = 0,
        /// 0..1, as in [`HudFrame`].
        damage_overall: f32 = 4,
        /// FL, FR, RL, RR: 0..255 is 0..100 % of the tread gone.
        tyre_wear: [u8; 4] = 8,
        /// The place's compound slot (supersoft 0, soft, medium, hard, intermediate, wet 5); 255 none set.
        tyre_compound: u8 = 12,
        /// 0 none, 1 requested, 2 in the lane, 3 in the box, 4 leaving.
        pit_state: u8 = 13,
        /// Laps completed (the car's lap clock).
        laps: u16 = 14,
        /// s; 0 none.
        last_lap_s: f32 = 16,
        /// s; 0 none.
        best_lap_s: f32 = 20,
        /// s; 0 before the first crossing.
        current_lap_s: f32 = 24,
        /// [`car_status_flag`] bits.
        flags: u32 = 28,
    }
}

abi_struct! {
    /// One contact in a [`FieldFrame`]'s ring.
    #[repr(C)]
    pub struct IncidentEntry (size = 16, align = 4) {
        /// The world's step, low 32 bits.
        step_lo: u32 = 0,
        /// Grid place a.
        car_a: u8 = 4,
        /// Grid place b; 255 a wall.
        car_b: u8 = 5,
        /// 0 car to car, 1 car to wall.
        kind: u8 = 6,
        /// 0..3.
        severity: u8 = 7,
        /// Closing speed, m/s.
        impact_ms: f32 = 8,
        /// Car a's place along the lap, m.
        track_s_m: f32 = 12,
    }
}

abi_struct! {
    /// The field: every grid place's race status and the last contacts.
    #[repr(C, align(64))]
    pub struct FieldFrame (size = 1216, align = 64) {
        /// Publish sequence (the publisher's).
        seq: u32 = 0,
        /// The pose publish it goes with (the publisher's).
        pose_seq: u32 = 4,
        /// The world's step, low 32 bits.
        step_lo: u32 = 8,
        /// Contacts recorded since the race start.
        incident_total: u32 = 12,
        /// Bit i: place i has a car.
        cars_live: u32 = 16,
        /// Bit i: place i has an autonomous driver.
        ai_driven: u32 = 20,
        /// Padding.
        _pad: [u32; 10] = 24,
        /// Per grid place.
        cars: [CarStatusEntry; 20] = 64,
        /// Contact ring: incident k at `k % FIELD_INCIDENTS`.
        incidents: [IncidentEntry; 32] = 704,
    }
}

abi_struct! {
    /// The page's per-frame targets for the AI-driven cars. Written `seq`, then the arrays, then `seq_end` with the
    /// same value; the sim latches it at a step batch's start only when the two agree and differ from the last it
    /// latched (two that differ are a torn read: no new command).
    #[repr(C, align(64))]
    pub struct FieldCommand (size = 192, align = 64) {
        /// Written first.
        seq: u32 = 0,
        /// Padding.
        _pad: [u32; 3] = 4,
        /// m/s the driver may target: NaN no cap, ≤ 0 come to a stop.
        cap_ms: [f32; 20] = 16,
        /// m, + right, off the car's line: NaN none; held to ±6 m.
        line_bias_m: [f32; 20] = 96,
        /// Written last, equal to `seq`.
        seq_end: u32 = 176,
        /// Padding.
        _pad2: [u32; 3] = 180,
    }
}

abi_struct! {
    /// The whole `SharedArrayBuffer`, as one struct so the section offsets are
    /// checked by the compiler too.
    #[repr(C, align(64))]
    pub struct SimSharedBuffer (size = 27648, align = 64) {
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
        /// Field triple buffer.
        field: [FieldFrame; 3] = 23808,
        /// The page's targets for the AI-driven cars.
        field_cmd: FieldCommand = 27456,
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
    assert!(offset_of!(SimSharedBuffer, field) == SAB_FIELD_OFFSET);
    assert!(offset_of!(SimSharedBuffer, field_cmd) == SAB_FIELD_CMD_OFFSET);
    assert!(size_of::<[FieldFrame; SAB_FIELD_SLOTS]>() == 3_648);
    assert!(size_of::<[CarStatusEntry; MAX_GRID_CARS]>() == 640);
    assert!(size_of::<[IncidentEntry; FIELD_INCIDENTS]>() == 512);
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
    let consts: [(&str, usize); 23] = [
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
        ("SAB_FIELD_SLOTS", SAB_FIELD_SLOTS),
        ("FIELD_INCIDENTS", FIELD_INCIDENTS),
        ("FFB_RING_LEN", FFB_RING_LEN),
        ("SAB_HEADER_OFFSET", SAB_HEADER_OFFSET),
        ("SAB_CMD_OFFSET", SAB_CMD_OFFSET),
        ("SAB_POSES_OFFSET", SAB_POSES_OFFSET),
        ("SAB_HUD_OFFSET", SAB_HUD_OFFSET),
        ("SAB_FLUX_OFFSET", SAB_FLUX_OFFSET),
        ("SAB_FFB_RING_OFFSET", SAB_FFB_RING_OFFSET),
        ("SAB_FIELD_OFFSET", SAB_FIELD_OFFSET),
        ("SAB_FIELD_CMD_OFFSET", SAB_FIELD_CMD_OFFSET),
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
    push_struct::<CarStatusEntry>(&mut out);
    push_struct::<IncidentEntry>(&mut out);
    push_struct::<FieldFrame>(&mut out);
    push_struct::<FieldCommand>(&mut out);
    push_struct::<SimSharedBuffer>(&mut out);
    out.push_str("end\n");
    out
}

/// SHA-256 of [`layout_fingerprint_text`].
#[must_use]
pub fn layout_fingerprint_sha256() -> [u8; 32] {
    Sha256::digest(layout_fingerprint_text().as_bytes()).into()
}

// ---- buffer sections by slot

/// Byte offset of input-command slot `slot` (`0..SAB_CMD_SLOTS`).
#[must_use]
pub const fn sab_cmd_offset(slot: usize) -> usize {
    SAB_CMD_OFFSET + slot * InputCommand::SIZE
}

/// Byte offset of car `car` in pose slot `slot`.
#[must_use]
pub const fn sab_pose_offset(slot: usize, car: usize) -> usize {
    SAB_POSES_OFFSET + (slot * MAX_GRID_CARS + car) * CarPoseFrame::SIZE
}

/// Byte offset of HUD slot `slot`.
#[must_use]
pub const fn sab_hud_offset(slot: usize) -> usize {
    SAB_HUD_OFFSET + slot * HudFrame::SIZE
}

/// Byte offset of track-flux slot `slot`.
#[must_use]
pub const fn sab_flux_offset(slot: usize) -> usize {
    SAB_FLUX_OFFSET + slot * TrackSectorFluxBuffer::SIZE
}

/// Byte offset of field slot `slot`.
#[must_use]
pub const fn sab_field_offset(slot: usize) -> usize {
    SAB_FIELD_OFFSET + slot * FieldFrame::SIZE
}

/// Writes the header's `ffb_write_idx` word (little-endian) into a whole buffer image.
///
/// # Panics
/// When `sab` is shorter than the header.
pub fn write_header_ffb_write_idx(sab: &mut [u8], value: u32) {
    let at = SAB_HEADER_OFFSET + core::mem::offset_of!(SimSharedHeader, ffb_write_idx);
    sab[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

/// Reads the header's `ffb_write_idx` word from a whole buffer image.
///
/// # Panics
/// When `sab` is shorter than the header.
#[must_use]
pub fn read_header_ffb_write_idx(sab: &[u8]) -> u32 {
    let at = SAB_HEADER_OFFSET + core::mem::offset_of!(SimSharedHeader, ffb_write_idx);
    u32::from_le_bytes([sab[at], sab[at + 1], sab[at + 2], sab[at + 3]])
}

// ---- flag bits
// Mirrors of the flag words in `src/lib/sim/transport/abi.ts`. They move no
// offsets, so they are not part of the layout fingerprint; the tests pin each
// value against the TypeScript side.

/// `InputCommand.flags`.
pub mod input_flag {
    pub const SHIFT_UP: u32 = 1 << 0;
    pub const SHIFT_DOWN: u32 = 1 << 1;
    pub const NEUTRAL: u32 = 1 << 2;
    pub const SELECT_REVERSE: u32 = 1 << 3;
    pub const SELECT_FIRST: u32 = 1 << 4;
    /// Flap button / X-mode toggle (edge).
    pub const TOGGLE_AERO: u32 = 1 << 5;
    pub const OVERTAKE: u32 = 1 << 6;
    pub const MANUAL_OVERRIDE: u32 = 1 << 7;
    /// `rim_deg` is a wheel rim angle and steer comes from it.
    pub const STEER_RIM: u32 = 1 << 8;
    /// Pedal fields hold a real clutch (else the car works its own clutch).
    pub const CLUTCH_BOUND: u32 = 1 << 9;
    pub const HANDBRAKE_BOUND: u32 = 1 << 10;
    pub const PIT_LIMITER: u32 = 1 << 11;
    pub const BURNOUT: u32 = 1 << 12;
}

/// `CarStatusEntry.flags`.
pub mod car_status_flag {
    pub const AI_DRIVEN: u32 = 1 << 0;
    pub const HELD: u32 = 1 << 1;
    pub const PACE_CAPPED: u32 = 1 << 2;
    /// Driven by the page's racecraft alone (its cap and bias; the driver's own following and passing off).
    pub const PAGE_RACECRAFT: u32 = 1 << 3;
    pub const RETIRED: u32 = 1 << 4;
    pub const TERMINAL_DAMAGE: u32 = 1 << 5;
    /// Under 1 m along the lap in 5 s.
    pub const STUCK: u32 = 1 << 6;
    pub const PUNCTURE_ANY: u32 = 1 << 7;
    pub const IN_CONTACT: u32 = 1 << 8;
    /// Latched per-wheel tread-edge off-track bits since the last publish (FL, FR, RL, RR).
    pub const WHEEL_OFF_FL: u32 = 1 << 9;
    pub const WHEEL_OFF_FR: u32 = 1 << 10;
    pub const WHEEL_OFF_RL: u32 = 1 << 11;
    pub const WHEEL_OFF_RR: u32 = 1 << 12;
    /// Latched: all 4 wheels were simultaneously off-track (and not in pit lane) on any step since the last publish.
    pub const ALL_FOUR_OFF: u32 = 1 << 13;
}

/// [`HudFrame::track_limit_flags`].
pub mod hud_track_limit_flag {
    pub const WHEEL_OFF_FL: u32 = 1 << 0;
    pub const WHEEL_OFF_FR: u32 = 1 << 1;
    pub const WHEEL_OFF_RL: u32 = 1 << 2;
    pub const WHEEL_OFF_RR: u32 = 1 << 3;
    pub const ALL_FOUR_OFF: u32 = 1 << 4;
}

/// `CarPoseFrame.flags`.
pub mod pose_flag {
    pub const VALID: u32 = 1 << 0;
    pub const PLAYER: u32 = 1 << 1;
    pub const ON_TRACK: u32 = 1 << 2;
    pub const WALL_CONTACT: u32 = 1 << 3;
    pub const IN_PIT: u32 = 1 << 4;
    pub const RETIRED: u32 = 1 << 5;
    pub const BRAKE_LIGHT: u32 = 1 << 6;
    pub const HEADLIGHTS: u32 = 1 << 7;
    pub const RAIN_LIGHT: u32 = 1 << 8;
    pub const ERS_HARVEST_LIGHT: u32 = 1 << 9;
}

/// `HudFrame.flag_bits`.
pub mod hud_flag {
    pub const GREEN: u32 = 1 << 0;
    pub const YELLOW: u32 = 1 << 1;
    pub const DOUBLE_YELLOW: u32 = 1 << 2;
    pub const SAFETY_CAR: u32 = 1 << 3;
    pub const VSC: u32 = 1 << 4;
    pub const RED: u32 = 1 << 5;
    pub const BLUE: u32 = 1 << 6;
    pub const CHEQUERED: u32 = 1 << 7;
    pub const PIT_LIMITER: u32 = 1 << 8;
    pub const TC_ACTIVE: u32 = 1 << 9;
    pub const ABS_ACTIVE: u32 = 1 << 10;
    pub const LAP_INVALID: u32 = 1 << 11;
    pub const WALL_CONTACT: u32 = 1 << 12;
    pub const ENGINE_STALLED: u32 = 1 << 13;
    /// The car has a battery (hybrid or electric drive): the hybrid rows have something to show.
    pub const HAS_BATTERY: u32 = 1 << 14;
    /// The 2026 rules' Boost is on.
    pub const ERS_BOOST: u32 = 1 << 15;
    /// The Automatic Overtake is firing (`overtake_state` says only whether the driver's press is in use).
    pub const OVERTAKE_AUTO: u32 = 1 << 16;
    /// The car's motor is asked for extra: the Boost or Overtake under the 2026 rules, else its push.
    pub const MOTOR_PUSH: u32 = 1 << 17;
}

/// [`HudFrame::damage_flags`].
pub mod hud_damage_flag {
    /// A puncture, per corner in the damage's order.
    pub const PUNCTURE_FR: u32 = 1 << 0;
    pub const PUNCTURE_FL: u32 = 1 << 1;
    pub const PUNCTURE_RR: u32 = 1 << 2;
    pub const PUNCTURE_RL: u32 = 1 << 3;
    /// The damage put the car out.
    pub const TERMINAL: u32 = 1 << 4;
    /// Bent front suspension pulls the car left, or right (the page's `steerPull`).
    pub const PULL_LEFT: u32 = 1 << 5;
    pub const PULL_RIGHT: u32 = 1 << 6;
    /// V4: the engine lost power to an over-rev (a bent valve).
    pub const ENGINE_DAMAGED: u32 = 1 << 7;
    /// V4: the engine failed (over-rev or boiling coolant); the car is out.
    pub const ENGINE_FAILED: u32 = 1 << 8;
}

/// [`HudFrame::ers_mode`]: the car's performance mode.
pub mod hud_ers_mode {
    /// The car has no performance modes to choose from.
    pub const NONE: u8 = 0;
    pub const PSH: u8 = 1;
    pub const RAC: u8 = 2;
    pub const BAL: u8 = 3;
    pub const LIC: u8 = 4;
    pub const CHR: u8 = 5;
}

/// [`HudFrame::overtake_state`]: the 2026 Overtake.
pub mod hud_overtake_state {
    /// The car does not run the 2026 straight-mode rules.
    pub const NONE: u8 = 0;
    /// Not earned or not enabled.
    pub const UNAVAILABLE: u8 = 1;
    pub const AVAILABLE: u8 = 2;
    pub const IN_USE: u8 = 3;
}

/// `HudFrame.drs_or_aero_queue`.
pub mod aero_queue_flag {
    pub const ZONE: u32 = 1 << 0;
    pub const AVAILABLE: u32 = 1 << 1;
    pub const OPEN: u32 = 1 << 2;
    pub const QUEUED: u32 = 1 << 3;
    pub const STRAIGHT_AHEAD: u32 = 1 << 4;
}

/// `CarPoseFrame.active_aero_mode` / `HudFrame.active_aero_mode`.
pub mod aero_mode {
    pub const Z_MODE: u8 = 0;
    pub const X_MODE: u8 = 1;
}

/// `RadarEntry.flags_and_pos`: race position in the low 8 bits, [`radar_flag`] above.
pub const RADAR_POS_MASK: u32 = 0xff;

/// `RadarEntry.flags_and_pos` flag bits (above [`RADAR_POS_MASK`]).
pub mod radar_flag {
    pub const VALID: u32 = 1 << 8;
    pub const LAPPED: u32 = 1 << 9;
    pub const LAPPING: u32 = 1 << 10;
    pub const SAME_LAP_AHEAD: u32 = 1 << 11;
    pub const BLUE_FLAGGED: u32 = 1 << 12;
}

/// `HudFrame.backend_mode`.
pub mod backend_mode {
    pub const TS_WORKER: u32 = 0;
    pub const WASM_ST: u32 = 1;
    pub const WASM_MT: u32 = 2;
    pub const NATIVE_SIDECAR: u32 = 3;
}

// ---- sidecar WebSocket frames
// One binary message: a 16-byte header, then raw struct images, little-endian,
// exactly as they sit in the shared buffer (mirrors `encodeWsFrame` /
// `decodeWsFrame` in abi.ts). Not in the layout fingerprint; changing it bumps
// WS_FRAME_VERSION.
//
//   off size  field
//     0   4   magic (ABI_MAGIC, u32)
//     4   2   abi_version (u16)
//     6   1   kind (WsFrameKind)
//     7   1   frame version (WS_FRAME_VERSION)
//     8   4   seq (u32)
//    12   4   payload_len (u32, bytes)

/// Bytes before a frame's payload.
pub const WS_FRAME_HEADER_BYTES: usize = 16;
/// Frame encoding version (byte 7).
pub const WS_FRAME_VERSION: u8 = 1;

const _: () = assert!(ABI_VERSION <= u16::MAX as u32);
#[allow(clippy::cast_possible_truncation)]
const WS_ABI_VERSION: u16 = ABI_VERSION as u16;

/// What a frame's payload holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum WsFrameKind {
    /// One [`InputCommand`].
    Input = 1,
    /// `car_count` [`CarPoseFrame`]s.
    Poses = 2,
    /// One [`HudFrame`].
    Hud = 3,
    /// One [`TrackSectorFluxBuffer`].
    Flux = 4,
    /// `f32` FFB samples, oldest first.
    Ffb = 5,
    /// One [`FieldFrame`].
    Field = 6,
    /// One [`FieldCommand`].
    FieldCmd = 7,
}

impl WsFrameKind {
    /// The kind for a wire byte, if it names one.
    #[must_use]
    pub const fn from_u8(b: u8) -> Option<Self> {
        match b {
            1 => Some(Self::Input),
            2 => Some(Self::Poses),
            3 => Some(Self::Hud),
            4 => Some(Self::Flux),
            5 => Some(Self::Ffb),
            6 => Some(Self::Field),
            7 => Some(Self::FieldCmd),
            _ => None,
        }
    }

    /// Bytes per payload element: the payload length must be a multiple.
    #[must_use]
    pub const fn payload_stride(self) -> usize {
        use core::mem::size_of;
        match self {
            Self::Input => size_of::<InputCommand>(),
            Self::Poses => size_of::<CarPoseFrame>(),
            Self::Hud => size_of::<HudFrame>(),
            Self::Flux => size_of::<TrackSectorFluxBuffer>(),
            Self::Ffb => size_of::<f32>(),
            Self::Field => size_of::<FieldFrame>(),
            Self::FieldCmd => size_of::<FieldCommand>(),
        }
    }

    /// Largest payload this kind may carry.
    #[must_use]
    pub const fn payload_max(self) -> usize {
        use core::mem::size_of;
        match self {
            Self::Input => size_of::<InputCommand>(),
            Self::Poses => size_of::<CarPoseFrame>() * MAX_GRID_CARS,
            Self::Hud => size_of::<HudFrame>(),
            Self::Flux => size_of::<TrackSectorFluxBuffer>(),
            Self::Ffb => FFB_RING_LEN * size_of::<f32>(),
            Self::Field => size_of::<FieldFrame>(),
            Self::FieldCmd => size_of::<FieldCommand>(),
        }
    }

    const fn payload_len_ok(self, len: usize) -> bool {
        len % self.payload_stride() == 0 && len <= self.payload_max()
    }
}

/// A decoded frame header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WsFrameHeader {
    pub kind: WsFrameKind,
    pub seq: u32,
    /// Payload bytes.
    pub payload_len: u32,
    /// Byte offset of the payload in the message (always [`WS_FRAME_HEADER_BYTES`]).
    pub payload_offset: usize,
}

/// Why a frame could not be encoded or decoded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WsFrameError {
    /// The message is shorter than the 16-byte header.
    ShortHeader { len: usize },
    /// Bytes 0..4 are not [`ABI_MAGIC`].
    BadMagic(u32),
    /// Bytes 4..6 are not [`ABI_VERSION`].
    BadAbiVersion(u16),
    /// Byte 7 is not [`WS_FRAME_VERSION`].
    BadFrameVersion(u8),
    /// Byte 6 names no [`WsFrameKind`].
    UnknownKind(u8),
    /// The payload length is not a multiple of the kind's stride, is over its
    /// maximum, or disagrees with the message length.
    BadPayloadLen { kind: u8, len: usize },
    /// The output buffer cannot hold the frame.
    OutputTooSmall { need: usize, have: usize },
}

impl core::fmt::Display for WsFrameError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match *self {
            Self::ShortHeader { len } => write!(f, "frame of {len} bytes is shorter than its header"),
            Self::BadMagic(m) => write!(f, "frame magic {m:#010x} is not LCV4"),
            Self::BadAbiVersion(v) => write!(f, "frame ABI version {v}, want {ABI_VERSION}"),
            Self::BadFrameVersion(v) => write!(f, "frame version {v}, want {WS_FRAME_VERSION}"),
            Self::UnknownKind(k) => write!(f, "unknown frame kind {k}"),
            Self::BadPayloadLen { kind, len } => write!(f, "frame kind {kind}: bad payload length {len}"),
            Self::OutputTooSmall { need, have } => write!(f, "frame needs {need} bytes, output has {have}"),
        }
    }
}

impl std::error::Error for WsFrameError {}

/// Writes a frame (header, then `payload`) into the front of `out`; returns its
/// length. Same checks and bytes as `encodeWsFrame` in abi.ts.
///
/// # Errors
/// [`WsFrameError::BadPayloadLen`] when the payload does not fit the kind, and
/// [`WsFrameError::OutputTooSmall`] when `out` cannot hold the frame.
pub fn encode_ws_frame(out: &mut [u8], kind: WsFrameKind, seq: u32, payload: &[u8]) -> Result<usize, WsFrameError> {
    let len = payload.len();
    if !kind.payload_len_ok(len) {
        return Err(WsFrameError::BadPayloadLen { kind: kind as u8, len });
    }
    let total = WS_FRAME_HEADER_BYTES + len;
    if out.len() < total {
        return Err(WsFrameError::OutputTooSmall { need: total, have: out.len() });
    }
    // len <= payload_max <= 3840, so it fits a u32.
    let len32 = u32::try_from(len).map_err(|_| WsFrameError::BadPayloadLen { kind: kind as u8, len })?;
    out[0..4].copy_from_slice(&ABI_MAGIC.to_le_bytes());
    out[4..6].copy_from_slice(&WS_ABI_VERSION.to_le_bytes());
    out[6] = kind as u8;
    out[7] = WS_FRAME_VERSION;
    out[8..12].copy_from_slice(&seq.to_le_bytes());
    out[12..16].copy_from_slice(&len32.to_le_bytes());
    out[WS_FRAME_HEADER_BYTES..total].copy_from_slice(payload);
    Ok(total)
}

/// Reads a whole message's header; the payload is
/// `msg[h.payload_offset..h.payload_offset + h.payload_len]`. Checks in the
/// order `decodeWsFrame` does: length, magic, ABI version, frame version, kind,
/// payload length (which must also account for every byte of `msg`).
///
/// # Errors
/// The first check that fails, as a [`WsFrameError`].
pub fn decode_ws_frame(msg: &[u8]) -> Result<WsFrameHeader, WsFrameError> {
    if msg.len() < WS_FRAME_HEADER_BYTES {
        return Err(WsFrameError::ShortHeader { len: msg.len() });
    }
    let u32_at = |o: usize| u32::from_le_bytes([msg[o], msg[o + 1], msg[o + 2], msg[o + 3]]);
    let magic = u32_at(0);
    if magic != ABI_MAGIC {
        return Err(WsFrameError::BadMagic(magic));
    }
    let abi_version = u16::from_le_bytes([msg[4], msg[5]]);
    if abi_version != WS_ABI_VERSION {
        return Err(WsFrameError::BadAbiVersion(abi_version));
    }
    if msg[7] != WS_FRAME_VERSION {
        return Err(WsFrameError::BadFrameVersion(msg[7]));
    }
    let Some(kind) = WsFrameKind::from_u8(msg[6]) else {
        return Err(WsFrameError::UnknownKind(msg[6]));
    };
    let payload_len = u32_at(12);
    let len = payload_len as usize;
    if !kind.payload_len_ok(len) || WS_FRAME_HEADER_BYTES + len != msg.len() {
        return Err(WsFrameError::BadPayloadLen { kind: kind as u8, len });
    }
    Ok(WsFrameHeader { kind, seq: u32_at(8), payload_len, payload_offset: WS_FRAME_HEADER_BYTES })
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

    /// Pinned so any layout change is a deliberate, reviewed edit (an [`ABI_VERSION`] bump unless it only takes
    /// reserved bytes; see there). NEON-ARCH cross-checks this hash against the TS mirror.
    const PINNED_LAYOUT_SHA256: &str = "7b72a6e351866c478a19e8eaff1e65b1ed5eeca63a186667140f8f130e9a7e16";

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
            ("CarStatusEntry", size_of::<CarStatusEntry>(), align_of::<CarStatusEntry>()),
            ("IncidentEntry", size_of::<IncidentEntry>(), align_of::<IncidentEntry>()),
            ("FieldFrame", size_of::<FieldFrame>(), align_of::<FieldFrame>()),
            ("FieldCommand", size_of::<FieldCommand>(), align_of::<FieldCommand>()),
            ("SimSharedBuffer", size_of::<SimSharedBuffer>(), align_of::<SimSharedBuffer>()),
        ];
        for (n, s, a) in rows {
            println!("abi_struct {n} size={s} align={a}");
        }
        for f in SimSharedBuffer::FIELDS {
            println!("sab_section {} off={} size={} kind={} count={}", f.name, f.offset, f.size, f.kind, f.count);
        }
        assert_eq!(size_of::<SimSharedBuffer>(), 27_648);
    }

    /// Values printed by abi.ts (`INPUT_FLAG`, `POSE_FLAG`, ... as JSON).
    #[test]
    fn flag_bits_match_ts() {
        let input = [
            (input_flag::SHIFT_UP, 1),
            (input_flag::SHIFT_DOWN, 2),
            (input_flag::NEUTRAL, 4),
            (input_flag::SELECT_REVERSE, 8),
            (input_flag::SELECT_FIRST, 16),
            (input_flag::TOGGLE_AERO, 32),
            (input_flag::OVERTAKE, 64),
            (input_flag::MANUAL_OVERRIDE, 128),
            (input_flag::STEER_RIM, 256),
            (input_flag::CLUTCH_BOUND, 512),
            (input_flag::HANDBRAKE_BOUND, 1024),
            (input_flag::PIT_LIMITER, 2048),
            (input_flag::BURNOUT, 4096),
        ];
        let pose = [
            (pose_flag::VALID, 1),
            (pose_flag::PLAYER, 2),
            (pose_flag::ON_TRACK, 4),
            (pose_flag::WALL_CONTACT, 8),
            (pose_flag::IN_PIT, 16),
            (pose_flag::RETIRED, 32),
            (pose_flag::BRAKE_LIGHT, 64),
            (pose_flag::HEADLIGHTS, 128),
            (pose_flag::RAIN_LIGHT, 256),
            (pose_flag::ERS_HARVEST_LIGHT, 512),
        ];
        let hud = [
            (hud_flag::GREEN, 1),
            (hud_flag::YELLOW, 2),
            (hud_flag::DOUBLE_YELLOW, 4),
            (hud_flag::SAFETY_CAR, 8),
            (hud_flag::VSC, 16),
            (hud_flag::RED, 32),
            (hud_flag::BLUE, 64),
            (hud_flag::CHEQUERED, 128),
            (hud_flag::PIT_LIMITER, 256),
            (hud_flag::TC_ACTIVE, 512),
            (hud_flag::ABS_ACTIVE, 1024),
            (hud_flag::LAP_INVALID, 2048),
            (hud_flag::WALL_CONTACT, 4096),
            (hud_flag::ENGINE_STALLED, 8192),
            (hud_flag::HAS_BATTERY, 16384),
        ];
        let damage = [
            (hud_damage_flag::PUNCTURE_FR, 1),
            (hud_damage_flag::PUNCTURE_FL, 2),
            (hud_damage_flag::PUNCTURE_RR, 4),
            (hud_damage_flag::PUNCTURE_RL, 8),
            (hud_damage_flag::TERMINAL, 16),
            (hud_damage_flag::PULL_LEFT, 32),
            (hud_damage_flag::PULL_RIGHT, 64),
            (hud_damage_flag::ENGINE_DAMAGED, 128),
            (hud_damage_flag::ENGINE_FAILED, 256),
        ];
        let track_limit = [
            (hud_track_limit_flag::WHEEL_OFF_FL, 1),
            (hud_track_limit_flag::WHEEL_OFF_FR, 2),
            (hud_track_limit_flag::WHEEL_OFF_RL, 4),
            (hud_track_limit_flag::WHEEL_OFF_RR, 8),
            (hud_track_limit_flag::ALL_FOUR_OFF, 16),
        ];
        let car_status = [
            (car_status_flag::AI_DRIVEN, 1),
            (car_status_flag::HELD, 2),
            (car_status_flag::PACE_CAPPED, 4),
            (car_status_flag::PAGE_RACECRAFT, 8),
            (car_status_flag::RETIRED, 16),
            (car_status_flag::TERMINAL_DAMAGE, 32),
            (car_status_flag::STUCK, 64),
            (car_status_flag::PUNCTURE_ANY, 128),
            (car_status_flag::IN_CONTACT, 256),
            (car_status_flag::WHEEL_OFF_FL, 512),
            (car_status_flag::WHEEL_OFF_FR, 1024),
            (car_status_flag::WHEEL_OFF_RL, 2048),
            (car_status_flag::WHEEL_OFF_RR, 4096),
            (car_status_flag::ALL_FOUR_OFF, 8192),
        ];
        let aero_queue = [
            (aero_queue_flag::ZONE, 1),
            (aero_queue_flag::AVAILABLE, 2),
            (aero_queue_flag::OPEN, 4),
            (aero_queue_flag::QUEUED, 8),
            (aero_queue_flag::STRAIGHT_AHEAD, 16),
        ];
        let radar = [
            (radar_flag::VALID, 256),
            (radar_flag::LAPPED, 512),
            (radar_flag::LAPPING, 1024),
            (radar_flag::SAME_LAP_AHEAD, 2048),
            (radar_flag::BLUE_FLAGGED, 4096),
        ];
        let backend = [
            (backend_mode::TS_WORKER, 0),
            (backend_mode::WASM_ST, 1),
            (backend_mode::WASM_MT, 2),
            (backend_mode::NATIVE_SIDECAR, 3),
        ];
        for table in [&input[..], &pose, &hud, &damage, &track_limit, &car_status, &aero_queue, &radar, &backend] {
            for &(got, want) in table {
                assert_eq!(got, want);
            }
        }
        assert_eq!((aero_mode::Z_MODE, aero_mode::X_MODE), (0, 1));
        assert_eq!(RADAR_POS_MASK, 0xff);
        assert_eq!(radar_flag::VALID & RADAR_POS_MASK, 0, "radar flags sit above the position byte");
        // The fingerprint is unchanged by the mirrors.
        assert_eq!(hex(&layout_fingerprint_sha256()), PINNED_LAYOUT_SHA256);
    }

    /// Every struct writes the bytes it reads, field by field at its offsets, little-endian.
    #[test]
    fn le_images_round_trip() {
        let pattern = |n: usize| -> Vec<u8> { (0..n).map(|i| ((i * 37 + 11) % 251) as u8).collect() };
        fn round<S: AbiStruct + AbiLe>(bytes: &[u8]) {
            let s = <S as AbiLe>::read_le(bytes);
            let mut out = vec![0u8; core::mem::size_of::<S>()];
            s.write_le(&mut out);
            assert_eq!(out, &bytes[..out.len()], "{}", S::NAME);
        }
        // Floats read from arbitrary bytes may be NaN with any payload: to_bits round-trips them all
        round::<SimSharedHeader>(&pattern(64));
        round::<InputCommand>(&pattern(128));
        round::<CarPoseFrame>(&pattern(192));
        round::<HudFrame>(&pattern(1536));
        round::<TrackSectorFluxBuffer>(&pattern(2112));
        round::<SimSharedBuffer>(&pattern(SAB_TOTAL_BYTES));

        let mut cmd = InputCommand::zeroed();
        cmd.seq = 0x0102_0304;
        cmd.throttle = 0.75;
        cmd.steer = -0.5;
        cmd.flags = input_flag::SHIFT_UP | input_flag::TOGGLE_AERO;
        let mut b = [0u8; 128];
        cmd.write_le(&mut b);
        assert_eq!(b[..4], [4, 3, 2, 1]);
        assert_eq!(b[24..28], 0.75f32.to_le_bytes());
        assert_eq!(b[32..36], (-0.5f32).to_le_bytes());
        assert_eq!(u32::from_le_bytes([b[4], b[5], b[6], b[7]]), 33);
        let back = InputCommand::read_le(&b);
        assert_eq!((back.seq, back.throttle, back.steer, back.flags), (cmd.seq, cmd.throttle, cmd.steer, cmd.flags));

        let mut sab = vec![0u8; SAB_TOTAL_BYTES];
        write_header_ffb_write_idx(&mut sab, 77);
        assert_eq!(sab[40..44], 77u32.to_le_bytes());
        assert_eq!(read_header_ffb_write_idx(&sab), 77);
        assert_eq!((sab_cmd_offset(1), sab_pose_offset(1, 0), sab_pose_offset(0, 19)), (192, 320 + 3840, 320 + 19 * 192));
        assert_eq!((sab_hud_offset(2), sab_flux_offset(1)), (11_840 + 3072, 16_448 + 2112));
        assert_eq!(hex(&layout_fingerprint_sha256()), PINNED_LAYOUT_SHA256);
    }

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    /// Wire bytes produced by abi.ts `encodeWsFrame` (Node 24, 14 Dec 2026).
    const TS_POSES_HEADER: &str = "3456434c02000201efbeadde80010000";
    const TS_POSES_PAYLOAD_HEAD: &str = "030a11181f262d34";
    const TS_FFB_FRAME: &str = "3456434c02000501070000000c0000000000003f0000a0bfa69b443b";

    #[test]
    fn ws_frame_matches_ts_wire_bytes() {
        // Poses: two cars, payload byte i = (i * 7 + 3) & 0xff, seq 0xDEADBEEF.
        let payload: Vec<u8> = (0..384u32).map(|i| ((i * 7 + 3) & 0xff) as u8).collect();
        let mut out = vec![0u8; WS_FRAME_HEADER_BYTES + payload.len()];
        let n = encode_ws_frame(&mut out, WsFrameKind::Poses, 0xDEAD_BEEF, &payload).unwrap();
        assert_eq!(n, 400);
        assert_eq!(out[..16], unhex(TS_POSES_HEADER)[..]);
        assert_eq!(out[16..24], unhex(TS_POSES_PAYLOAD_HEAD)[..]);
        let h = decode_ws_frame(&out).unwrap();
        assert_eq!(h, WsFrameHeader { kind: WsFrameKind::Poses, seq: 0xDEAD_BEEF, payload_len: 384, payload_offset: 16 });
        assert_eq!(&out[h.payload_offset..], &payload[..]);

        // FFB: three f32 samples, seq 7.
        let samples: Vec<u8> = [0.5f32, -1.25, 3e-3].iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut out = [0u8; 28];
        assert_eq!(encode_ws_frame(&mut out, WsFrameKind::Ffb, 7, &samples), Ok(28));
        assert_eq!(out[..], unhex(TS_FFB_FRAME)[..]);
        let h = decode_ws_frame(&unhex(TS_FFB_FRAME)).unwrap();
        assert_eq!((h.kind, h.seq, h.payload_len), (WsFrameKind::Ffb, 7, 12));

        // Strides and maxima as abi.ts PAYLOAD_STRIDE / PAYLOAD_MAX.
        let kinds = [
            (WsFrameKind::Input, 128, 128),
            (WsFrameKind::Poses, 192, 3840),
            (WsFrameKind::Hud, 1536, 1536),
            (WsFrameKind::Flux, 2112, 2112),
            (WsFrameKind::Ffb, 4, 1024),
            (WsFrameKind::Field, 1216, 1216),
            (WsFrameKind::FieldCmd, 192, 192),
        ];
        for (k, stride, max) in kinds {
            assert_eq!((k.payload_stride(), k.payload_max()), (stride, max), "{k:?}");
            assert_eq!(WsFrameKind::from_u8(k as u8), Some(k));
        }
        // Field and FieldCmd round-trip at their exact sizes.
        let mut field_out = vec![0u8; WS_FRAME_HEADER_BYTES + FieldFrame::SIZE];
        let field_payload = vec![0xA5u8; FieldFrame::SIZE];
        assert_eq!(encode_ws_frame(&mut field_out, WsFrameKind::Field, 42, &field_payload), Ok(WS_FRAME_HEADER_BYTES + FieldFrame::SIZE));
        assert_eq!(
            decode_ws_frame(&field_out),
            Ok(WsFrameHeader { kind: WsFrameKind::Field, seq: 42, payload_len: 1216, payload_offset: 16 })
        );
        let mut cmd_out = vec![0u8; WS_FRAME_HEADER_BYTES + FieldCommand::SIZE];
        let cmd_payload = vec![0x5Au8; FieldCommand::SIZE];
        assert_eq!(encode_ws_frame(&mut cmd_out, WsFrameKind::FieldCmd, 99, &cmd_payload), Ok(WS_FRAME_HEADER_BYTES + FieldCommand::SIZE));
        assert_eq!(
            decode_ws_frame(&cmd_out),
            Ok(WsFrameHeader { kind: WsFrameKind::FieldCmd, seq: 99, payload_len: 192, payload_offset: 16 })
        );
        // A zero-length payload is valid, as in abi.ts.
        let mut out = [0u8; 16];
        assert_eq!(encode_ws_frame(&mut out, WsFrameKind::Input, 1, &[]), Ok(16));
        assert_eq!(decode_ws_frame(&out).unwrap().payload_len, 0);
        // Layout fingerprint stays unchanged.
        assert_eq!(hex(&layout_fingerprint_sha256()), PINNED_LAYOUT_SHA256);
    }

    #[test]
    fn ws_frame_rejects_bad_frames() {
        let good = unhex(TS_FFB_FRAME);
        let with = |i: usize, b: u8| {
            let mut m = good.clone();
            m[i] = b;
            m
        };
        assert_eq!(decode_ws_frame(&good[..15]), Err(WsFrameError::ShortHeader { len: 15 }));
        assert_eq!(decode_ws_frame(&with(0, 0x35)), Err(WsFrameError::BadMagic(0x4C43_5635)));
        assert_eq!(decode_ws_frame(&with(4, 1)), Err(WsFrameError::BadAbiVersion(1)));
        assert_eq!(decode_ws_frame(&with(5, 1)), Err(WsFrameError::BadAbiVersion(258)));
        assert_eq!(decode_ws_frame(&with(7, 2)), Err(WsFrameError::BadFrameVersion(2)));
        assert_eq!(decode_ws_frame(&with(6, 0)), Err(WsFrameError::UnknownKind(0)));
        assert_eq!(decode_ws_frame(&with(6, 8)), Err(WsFrameError::UnknownKind(8)));
        // Frame version is checked before kind, as in decodeWsFrame.
        let mut m = with(6, 9);
        m[7] = 0;
        assert_eq!(decode_ws_frame(&m), Err(WsFrameError::BadFrameVersion(0)));
        // Misaligned: 13 bytes declared for f32 samples.
        let mut m = good.clone();
        m[12] = 13;
        m.push(0);
        assert_eq!(decode_ws_frame(&m), Err(WsFrameError::BadPayloadLen { kind: 5, len: 13 }));
        // Declared length disagrees with the message (truncated, then trailing bytes).
        assert_eq!(decode_ws_frame(&good[..24]), Err(WsFrameError::BadPayloadLen { kind: 5, len: 12 }));
        let mut m = good.clone();
        m.extend_from_slice(&[0; 4]);
        assert_eq!(decode_ws_frame(&m), Err(WsFrameError::BadPayloadLen { kind: 5, len: 12 }));
        // Oversized: 1028 bytes of FFB, 3 poses' worth of Input, u32::MAX.
        let mut m = good[..16].to_vec();
        m[12..16].copy_from_slice(&1028u32.to_le_bytes());
        m.resize(16 + 1028, 0);
        assert_eq!(decode_ws_frame(&m), Err(WsFrameError::BadPayloadLen { kind: 5, len: 1028 }));
        let mut m = good[..16].to_vec();
        m[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(decode_ws_frame(&m), Err(WsFrameError::BadPayloadLen { kind: 5, len: u32::MAX as usize }));

        // Encode side.
        let mut out = [0u8; 4096];
        assert_eq!(
            encode_ws_frame(&mut out, WsFrameKind::Input, 0, &[0; 256]),
            Err(WsFrameError::BadPayloadLen { kind: 1, len: 256 })
        );
        assert_eq!(
            encode_ws_frame(&mut out, WsFrameKind::Poses, 0, &[0; 100]),
            Err(WsFrameError::BadPayloadLen { kind: 2, len: 100 })
        );
        assert_eq!(
            encode_ws_frame(&mut out, WsFrameKind::Poses, 0, &[0; 192 * 21]),
            Err(WsFrameError::BadPayloadLen { kind: 2, len: 4032 })
        );
        assert_eq!(
            encode_ws_frame(&mut out[..100], WsFrameKind::Input, 0, &[0; 128]),
            Err(WsFrameError::OutputTooSmall { need: 144, have: 100 })
        );
    }
}
