//! The LCS4 chassis-setup wire and `clampChassisSetup`: ports of
//! `src/lib/sim/transport/setup-wire.ts` and `src/lib/sim/car-setup.ts`.
//!
//! A wire is 260 bytes, little-endian:
//!
//! | offset | type | value |
//! |---|---|---|
//! | 0 | u32 | magic `0x3453434c` ("LCS4") |
//! | 4 | u16 | version 1 |
//! | 6 | u16 | field count 61 |
//! | 8 | u32 | FNV-1a of the field names joined with `,` (`0xdfae2231`) |
//! | 12 | u32 | reserved, 0 |
//! | 16 | 61 × f32 | the fields in [`SETUP_WIRE_FIELDS`] order |
//!
//! Encoding clamps the setup first; decoding checks the header in the TS's
//! order, reads the fields (bytes past 260 are allowed) and clamps them, so a
//! decoded setup is always one the garage could have made. Clamping rounds
//! each value to its step and range ([`CHASSIS_LIMITS`]) exactly as the TS
//! does, `Math.round`, `toFixed(3)` and all; a NaN or infinite value keeps its
//! default (0), and an anti-roll bar at or below −100 % is detached
//! ([`ARB_DETACHED_PCT`]).
//!
//! `clampChassisSetup` also reads two keys of setups saved before the dampers
//! were split (`bumpPct`, `reboundPct`); they never reach the wire, so they
//! are not here.

use core::fmt;

/// `"LCS4"` read as a little-endian u32.
pub const SETUP_WIRE_MAGIC: u32 = 0x3453_434c;
/// Wire format version.
pub const SETUP_WIRE_VERSION: u16 = 1;
/// Header bytes before the fields.
pub const SETUP_WIRE_HEADER_BYTES: usize = 16;
/// Fields on the wire.
pub const SETUP_WIRE_FIELD_COUNT: usize = 61;
/// Bytes of a whole wire.
pub const SETUP_WIRE_BYTES: usize = SETUP_WIRE_HEADER_BYTES + SETUP_WIRE_FIELD_COUNT * 4;
/// The anti-roll bar setting that disconnects it (−100 %).
pub const ARB_DETACHED_PCT: f64 = -100.0;

/// A field's range and step (`SetupRange`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SetupRange {
    /// Lowest value.
    pub min: f64,
    /// Highest value.
    pub max: f64,
    /// Values are whole multiples of this.
    pub step: f64,
}

const fn r(min: f64, max: f64, step: f64) -> SetupRange {
    SetupRange { min, max, step }
}

macro_rules! chassis_setup {
    ($($(#[$doc:meta])* $field:ident = $name:literal, $range:expr;)*) => {
        /// The garage's chassis setup (`ChassisSetup`): each field a change from the car's baseline, 0 for none.
        #[derive(Debug, Clone, Copy, PartialEq, Default)]
        pub struct ChassisSetup {
            $($(#[$doc])* pub $field: f64,)*
        }

        /// The field names in wire order (`SETUP_WIRE_FIELDS`), as the TS spells them.
        pub const SETUP_WIRE_FIELDS: [&str; SETUP_WIRE_FIELD_COUNT] = [$($name,)*];

        /// Each field's range and step, in wire order (`CHASSIS_LIMITS`).
        pub const CHASSIS_LIMITS: [SetupRange; SETUP_WIRE_FIELD_COUNT] = [$($range,)*];

        impl ChassisSetup {
            /// The fields in wire order.
            #[must_use]
            pub const fn to_array(&self) -> [f64; SETUP_WIRE_FIELD_COUNT] {
                [$(self.$field,)*]
            }

            /// A setup from fields in wire order.
            #[must_use]
            pub const fn from_array(v: [f64; SETUP_WIRE_FIELD_COUNT]) -> Self {
                let [$($field,)*] = v;
                Self { $($field,)* }
            }
        }
    };
}

chassis_setup! {
    /// Front wing (clicks).
    front_wing_clicks = "frontWingClicks", r(-25.0, 25.0, 1.0);
    /// Rear wing (clicks).
    rear_wing_clicks = "rearWingClicks", r(-25.0, 25.0, 1.0);
    /// Front ride height (mm).
    ride_height_front_mm = "rideHeightFrontMm", r(-15.0, 15.0, 1.0);
    /// Rear ride height (mm).
    ride_height_rear_mm = "rideHeightRearMm", r(-15.0, 15.0, 1.0);
    /// Front springs (%).
    spring_front_pct = "springFrontPct", r(-30.0, 30.0, 1.5);
    /// Rear springs (%).
    spring_rear_pct = "springRearPct", r(-30.0, 30.0, 1.5);
    /// Front anti-roll bar (%); −100 detaches it.
    arb_front_pct = "arbFrontPct", r(-50.0, 50.0, 5.0);
    /// Rear anti-roll bar (%); −100 detaches it.
    arb_rear_pct = "arbRearPct", r(-50.0, 50.0, 5.0);
    /// Front slow bump (%).
    bump_front_pct = "bumpFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear slow bump (%).
    bump_rear_pct = "bumpRearPct", r(-40.0, 40.0, 5.0);
    /// Front fast bump (%).
    fast_bump_front_pct = "fastBumpFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear fast bump (%).
    fast_bump_rear_pct = "fastBumpRearPct", r(-40.0, 40.0, 5.0);
    /// Front slow rebound (%).
    rebound_front_pct = "reboundFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear slow rebound (%).
    rebound_rear_pct = "reboundRearPct", r(-40.0, 40.0, 5.0);
    /// Front fast rebound (%).
    fast_rebound_front_pct = "fastReboundFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear fast rebound (%).
    fast_rebound_rear_pct = "fastReboundRearPct", r(-40.0, 40.0, 5.0);
    /// Front toe (°).
    toe_front_deg = "toeFrontDeg", r(-0.6, 0.6, 0.01);
    /// Rear toe (°).
    toe_rear_deg = "toeRearDeg", r(-0.6, 0.6, 0.01);
    /// Brake power (%).
    brake_power_pct = "brakePowerPct", r(-20.0, 0.0, 1.0);
    /// Engine braking (%).
    engine_braking_pct = "engineBrakingPct", r(-50.0, 100.0, 5.0);
    /// Steering ratio change.
    steer_ratio_delta = "steerRatioDelta", r(-2.6, 3.4, 0.1);
    /// Front bump-stop rate (%).
    bump_stop_rate_front_pct = "bumpStopRateFrontPct", r(-60.0, 100.0, 10.0);
    /// Rear bump-stop rate (%).
    bump_stop_rate_rear_pct = "bumpStopRateRearPct", r(-60.0, 100.0, 10.0);
    /// Front bump-stop range (mm).
    bump_stop_range_front_mm = "bumpStopRangeFrontMm", r(-15.0, 20.0, 1.0);
    /// Rear bump-stop range (mm).
    bump_stop_range_rear_mm = "bumpStopRangeRearMm", r(-15.0, 20.0, 1.0);
    /// Differential preload (N·m).
    diff_preload_nm = "diffPreloadNm", r(-80.0, 200.0, 10.0);
    /// Front brake ducts (steps).
    brake_duct_front = "brakeDuctFront", r(-3.0, 3.0, 1.0);
    /// Rear brake ducts (steps).
    brake_duct_rear = "brakeDuctRear", r(-3.0, 3.0, 1.0);
    /// Fuel (kg).
    fuel_delta_kg = "fuelDeltaKg", r(-50.0, 80.0, 1.0);
    /// Front heave spring (%).
    heave_spring_front_pct = "heaveSpringFrontPct", r(-40.0, 60.0, 2.0);
    /// Rear heave spring (%).
    heave_spring_rear_pct = "heaveSpringRearPct", r(-40.0, 60.0, 2.0);
    /// Front heave packer (mm).
    heave_packer_front_mm = "heavePackerFrontMm", r(-15.0, 25.0, 1.0);
    /// Rear heave packer (mm).
    heave_packer_rear_mm = "heavePackerRearMm", r(-15.0, 25.0, 1.0);
    /// Front corner packer (mm).
    corner_packer_front_mm = "cornerPackerFrontMm", r(-15.0, 25.0, 1.0);
    /// Rear corner packer (mm).
    corner_packer_rear_mm = "cornerPackerRearMm", r(-15.0, 25.0, 1.0);
    /// Front heave slow bump (%).
    heave_bump_front_pct = "heaveBumpFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear heave slow bump (%).
    heave_bump_rear_pct = "heaveBumpRearPct", r(-40.0, 40.0, 5.0);
    /// Front heave fast bump (%).
    heave_fast_bump_front_pct = "heaveFastBumpFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear heave fast bump (%).
    heave_fast_bump_rear_pct = "heaveFastBumpRearPct", r(-40.0, 40.0, 5.0);
    /// Front heave slow rebound (%).
    heave_rebound_front_pct = "heaveReboundFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear heave slow rebound (%).
    heave_rebound_rear_pct = "heaveReboundRearPct", r(-40.0, 40.0, 5.0);
    /// Front heave fast rebound (%).
    heave_fast_rebound_front_pct = "heaveFastReboundFrontPct", r(-40.0, 40.0, 5.0);
    /// Rear heave fast rebound (%).
    heave_fast_rebound_rear_pct = "heaveFastReboundRearPct", r(-40.0, 40.0, 5.0);
    /// Radiator tape (steps).
    radiator_tape_steps = "radiatorTapeSteps", r(-2.0, 4.0, 1.0);
    /// Gear set (index into `gearSets`).
    gear_ratio_set = "gearRatioSet", r(0.0, 15.0, 1.0);
    /// Tyre blankets (−1 off, 0 the car's default, 1 on).
    tyre_blankets = "tyreBlankets", r(-1.0, 1.0, 1.0);
    /// Front caster (°).
    caster_front_deg = "casterFrontDeg", r(-4.0, 6.0, 0.1);
    /// Differential power lock (%).
    diff_power_pct = "diffPowerPct", r(-40.0, 40.0, 1.0);
    /// Differential coast lock (%).
    diff_coast_pct = "diffCoastPct", r(-40.0, 40.0, 1.0);
    /// Final drive (%).
    final_drive_pct = "finalDrivePct", r(-12.0, 12.0, 0.2);
    /// Turbo boost (%).
    turbo_boost_pct = "turboBoostPct", r(-35.0, 0.0, 5.0);
    /// AWD centre lock (%).
    awd_centre_lock_pct = "awdCentreLockPct", r(-50.0, 50.0, 5.0);
    /// Chassis torsion stiffness (%).
    chassis_torsion_pct = "chassisTorsionPct", r(-35.0, 35.0, 5.0);
    /// Front track width (mm).
    track_width_front_mm = "trackWidthFrontMm", r(-20.0, 20.0, 2.0);
    /// Rear track width (mm).
    track_width_rear_mm = "trackWidthRearMm", r(-30.0, 30.0, 5.0);
    /// Front heave inerter (%).
    heave_inerter_front_pct = "heaveInerterFrontPct", r(-100.0, 100.0, 5.0);
    /// Rear heave inerter (%).
    heave_inerter_rear_pct = "heaveInerterRearPct", r(-100.0, 100.0, 5.0);
    /// Front damper knee (%).
    damper_knee_front_pct = "damperKneeFrontPct", r(-50.0, 100.0, 5.0);
    /// Rear damper knee (%).
    damper_knee_rear_pct = "damperKneeRearPct", r(-50.0, 100.0, 5.0);
    /// Differential power ramp (°).
    diff_ramp_power_deg = "diffRampPowerDeg", r(-20.0, 20.0, 1.0);
    /// Differential coast ramp (°).
    diff_ramp_coast_deg = "diffRampCoastDeg", r(-20.0, 20.0, 1.0);
}

/// FNV-1a (32 bit) of the field names joined with `,`, as `fnv1a(SETUP_WIRE_FIELDS.join(","))` (ASCII names: a
/// UTF-16 code unit is a byte).
const fn fields_hash() -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    let mut i = 0;
    while i < SETUP_WIRE_FIELD_COUNT {
        if i > 0 {
            h = (h ^ b',' as u32).wrapping_mul(0x0100_0193);
        }
        let name = SETUP_WIRE_FIELDS[i].as_bytes();
        let mut j = 0;
        while j < name.len() {
            h = (h ^ name[j] as u32).wrapping_mul(0x0100_0193);
            j += 1;
        }
        i += 1;
    }
    h
}

/// The field-order hash in the header.
pub const SETUP_WIRE_FIELDS_HASH: u32 = fields_hash();
const _: () = assert!(SETUP_WIRE_FIELDS_HASH == 0xdfae_2231, "the LCS4 field order changed");
const _: () = assert!(SETUP_WIRE_BYTES == 260);

/// Why a wire was refused, in the order the TS checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupWireError {
    /// Fewer bytes than the header (the TS `RangeError` "shorter than its header").
    ShortHeader {
        /// Bytes given.
        len: usize,
    },
    /// Not `"LCS4"`.
    BadMagic(u32),
    /// Another version.
    BadVersion(u16),
    /// Another field count.
    BadFieldCount(u16),
    /// Another field order.
    BadFieldHash(u32),
    /// The reserved word is not 0.
    ReservedNotZero(u32),
    /// The header is whole but the fields are not (the TS `RangeError` "<n> bytes, want 260").
    ShortBody {
        /// Bytes given.
        len: usize,
    },
    /// The output for an encode is shorter than a wire (the TS `RangeError` "a setup needs 260 bytes").
    OutputTooSmall {
        /// Bytes given.
        len: usize,
    },
}

impl fmt::Display for SetupWireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::ShortHeader { .. } => f.write_str("setup wire: shorter than its header"),
            Self::BadMagic(_) => f.write_str("setup wire: magic is not LCS4"),
            Self::BadVersion(v) => write!(f, "setup wire: version {v}, want {SETUP_WIRE_VERSION}"),
            Self::BadFieldCount(n) => write!(f, "setup wire: {n} fields, want {SETUP_WIRE_FIELD_COUNT}"),
            Self::BadFieldHash(_) => f.write_str("setup wire: another field order"),
            Self::ReservedNotZero(_) => f.write_str("setup wire: reserved word is not 0"),
            Self::ShortBody { len } => write!(f, "setup wire: {len} bytes, want {SETUP_WIRE_BYTES}"),
            Self::OutputTooSmall { len } => write!(f, "a setup needs {SETUP_WIRE_BYTES} bytes, have {len}"),
        }
    }
}

impl core::error::Error for SetupWireError {}

/// `Math.round`: the nearest integer, halves up (toward +∞). ±0 come out as either sign; the caller's `toFixed`
/// prints both as 0.
fn js_round(y: f64) -> f64 {
    let f = y.floor();
    // y − floor(y) is exact except for y in (−0.5, 0), where it rounds but stays at or above 0.5; it is NaN for ±∞,
    // which keeps floor(±∞) = ±∞
    if y - f >= 0.5 { f + 1.0 } else { f }
}

/// The exact `a × b` as an unevaluated sum `p + e` (Dekker's two-product, without a fused multiply-add).
fn two_product(a: f64, b: f64) -> (f64, f64) {
    const SPLIT: f64 = 134_217_729.0; // 2^27 + 1
    let split = |x: f64| {
        let c = SPLIT * x;
        let hi = c - (c - x);
        (hi, x - hi)
    };
    let p = a * b;
    let (ah, al) = split(a);
    let (bh, bl) = split(b);
    let e = ((ah * bh - p) + ah * bl + al * bh) + al * bl;
    (p, e)
}

/// `Number(x.toFixed(3))` for `|x| < 1e15`: the integer n nearest the exact `|x| × 1000` (the larger on a tie),
/// over 1000, correctly rounded, with x's sign (and +0 for x = −0, as `toFixed` prints it).
fn js_to_fixed3(x: f64) -> f64 {
    // −0 is not below 0: toFixed prints it "0.000"
    let (neg, a) = if x < 0.0 { (true, -x) } else { (false, x.abs()) };
    let (p, e) = two_product(a, 1000.0);
    let f = p.floor();
    let d = p - f;
    let n = if d > 0.5 || (d == 0.5 && e >= 0.0) { f + 1.0 } else { f };
    let v = n / 1000.0;
    if neg { -v } else { v }
}

/// `clampChassisSetup` of one field's value: its default (0) for NaN or ±∞, −100 for an anti-roll bar at or
/// below −100, else rounded to its step, held in its range and to three decimals.
#[must_use]
pub fn clamp_field(index: usize, v: f64) -> f64 {
    if !v.is_finite() {
        return 0.0;
    }
    // arbFrontPct, arbRearPct
    if (index == 6 || index == 7) && v <= ARB_DETACHED_PCT {
        return ARB_DETACHED_PCT;
    }
    let SetupRange { min, max, step } = CHASSIS_LIMITS[index];
    let stepped = js_round(v / step) * step;
    // Math.max(min, Math.min(max, stepped)); a NaN cannot arise (v finite, step > 0)
    let held = if stepped > max { max } else { stepped };
    let held = if held < min { min } else { held };
    js_to_fixed3(held)
}

/// `clampChassisSetup`: every field clamped ([`clamp_field`]).
#[must_use]
pub fn clamp_chassis_setup(setup: &ChassisSetup) -> ChassisSetup {
    let mut v = setup.to_array();
    for (i, x) in v.iter_mut().enumerate() {
        *x = clamp_field(i, *x);
    }
    ChassisSetup::from_array(v)
}

/// `encodeChassisSetupWire`: the clamped setup into the first [`SETUP_WIRE_BYTES`] of `out`.
///
/// # Errors
/// [`SetupWireError::OutputTooSmall`] when `out` is shorter than a wire.
pub fn encode_chassis_setup_wire(setup: &ChassisSetup, out: &mut [u8]) -> Result<(), SetupWireError> {
    if out.len() < SETUP_WIRE_BYTES {
        return Err(SetupWireError::OutputTooSmall { len: out.len() });
    }
    let clean = clamp_chassis_setup(setup).to_array();
    out[0..4].copy_from_slice(&SETUP_WIRE_MAGIC.to_le_bytes());
    out[4..6].copy_from_slice(&SETUP_WIRE_VERSION.to_le_bytes());
    out[6..8].copy_from_slice(&(SETUP_WIRE_FIELD_COUNT as u16).to_le_bytes());
    out[8..12].copy_from_slice(&SETUP_WIRE_FIELDS_HASH.to_le_bytes());
    out[12..16].copy_from_slice(&0u32.to_le_bytes());
    for (i, v) in clean.iter().enumerate() {
        let at = SETUP_WIRE_HEADER_BYTES + i * 4;
        // DataView.setFloat32: round to nearest, ties to even
        #[allow(clippy::cast_possible_truncation)]
        out[at..at + 4].copy_from_slice(&(*v as f32).to_le_bytes());
    }
    Ok(())
}

/// [`encode_chassis_setup_wire`] into a new wire.
#[must_use]
pub fn encode_chassis_setup_wire_array(setup: &ChassisSetup) -> [u8; SETUP_WIRE_BYTES] {
    let mut out = [0u8; SETUP_WIRE_BYTES];
    // The array is exactly a wire long
    let _ = encode_chassis_setup_wire(setup, &mut out);
    out
}

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// `decodeChassisSetupWire`: the setup a wire holds, clamped. Bytes after the wire are ignored.
///
/// # Errors
/// The first fault the TS would throw for, in its order: header length, magic, version, field count, field order,
/// reserved word, wire length.
pub fn decode_chassis_setup_wire(bytes: &[u8]) -> Result<ChassisSetup, SetupWireError> {
    let len = bytes.len();
    if len < SETUP_WIRE_HEADER_BYTES {
        return Err(SetupWireError::ShortHeader { len });
    }
    let magic = u32_at(bytes, 0);
    if magic != SETUP_WIRE_MAGIC {
        return Err(SetupWireError::BadMagic(magic));
    }
    let version = u16_at(bytes, 4);
    if version != SETUP_WIRE_VERSION {
        return Err(SetupWireError::BadVersion(version));
    }
    let count = u16_at(bytes, 6);
    if usize::from(count) != SETUP_WIRE_FIELD_COUNT {
        return Err(SetupWireError::BadFieldCount(count));
    }
    let hash = u32_at(bytes, 8);
    if hash != SETUP_WIRE_FIELDS_HASH {
        return Err(SetupWireError::BadFieldHash(hash));
    }
    let reserved = u32_at(bytes, 12);
    if reserved != 0 {
        return Err(SetupWireError::ReservedNotZero(reserved));
    }
    if len < SETUP_WIRE_BYTES {
        return Err(SetupWireError::ShortBody { len });
    }
    let mut v = [0.0; SETUP_WIRE_FIELD_COUNT];
    for (i, x) in v.iter_mut().enumerate() {
        *x = f64::from(f32::from_bits(u32_at(bytes, SETUP_WIRE_HEADER_BYTES + i * 4)));
    }
    let mut s = ChassisSetup::from_array(v);
    s = clamp_chassis_setup(&s);
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arb_fields_are_six_and_seven() {
        assert_eq!((SETUP_WIRE_FIELDS[6], SETUP_WIRE_FIELDS[7]), ("arbFrontPct", "arbRearPct"));
    }

    #[test]
    fn js_round_halves_up() {
        for (y, want) in [(2.5, 3.0), (-2.5, -2.0), (0.499_999_999_999_999_94, 0.0), (-0.5, 0.0), (-1.5, -1.0), (1e300, 1e300)] {
            assert_eq!(js_round(y), want, "{y}");
        }
        assert_eq!(js_round(f64::INFINITY), f64::INFINITY);
        assert_eq!(js_round(f64::NEG_INFINITY), f64::NEG_INFINITY);
    }

    #[test]
    fn to_fixed3_ties_away_from_zero_on_the_exact_value() {
        // The double 1.0005 is a little below 1.0005: (1.0005).toFixed(3) is "1.000"
        assert_eq!(js_to_fixed3(1.0005), 1.0);
        // The double 0.0005 is a little above 0.0005
        assert_eq!(js_to_fixed3(0.000_5), 0.001);
        // 0.0625 is exact: 62.5 is a true tie, the larger n
        assert_eq!(js_to_fixed3(0.062_5), 0.063);
        assert_eq!(js_to_fixed3(-0.062_5), -0.063);
        assert_eq!(js_to_fixed3(-0.000_5), -0.001);
        assert!(js_to_fixed3(-0.0).is_sign_positive());
        assert_eq!(js_to_fixed3(0.1 * 3.0), 0.3);
    }

    #[test]
    fn round_trip_and_short_output() {
        let s = ChassisSetup { arb_front_pct: -100.0, toe_rear_deg: 0.12, fuel_delta_kg: 12.0, ..ChassisSetup::default() };
        let w = encode_chassis_setup_wire_array(&s);
        assert_eq!(decode_chassis_setup_wire(&w), Ok(clamp_chassis_setup(&ChassisSetup { toe_rear_deg: f64::from(0.12f32), ..s })));
        assert_eq!(encode_chassis_setup_wire(&s, &mut [0; 259]), Err(SetupWireError::OutputTooSmall { len: 259 }));
    }
}
