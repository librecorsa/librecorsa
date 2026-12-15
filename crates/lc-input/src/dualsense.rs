//! Sony DualSense / DualSense Edge output reports, byte for byte as the game's `src/lib/input/dualsense-protocol.ts`
//! builds them (the layout Linux hid-playstation documents): the 47-byte common block (rumble, adaptive triggers,
//! lightbar, LEDs), USB report 0x02, Bluetooth report 0x31 with its CRC-32 and the Bluetooth HD-haptics report 0x32
//! (32 stereo frames at 3 kHz). `tests/dualsense_ts.rs` compares them with the TypeScript's own output.
//!
//! The adaptive-trigger encodings follow John "Nielk1" Klein's DualSense trigger effect generator (revision 6, MIT
//! License; see CREDITS.md). [`TriggerEffect::Weapon`] comes from that generator too; the game does not use it, so it
//! has no TypeScript to compare with and is tested against the generator's layout only.
//!
//! Offsets are into the report data without the report id byte.

#![forbid(unsafe_code)]

pub const SONY_VENDOR_ID: u16 = 0x054c;
pub const DUALSENSE_PRODUCT_ID: u16 = 0x0ce6;
pub const DUALSENSE_EDGE_PRODUCT_ID: u16 = 0x0df2;

pub const DS_USB_OUTPUT_REPORT_ID: u8 = 0x02;
pub const DS_BT_OUTPUT_REPORT_ID: u8 = 0x31;
pub const DS_BT_HAPTICS_REPORT_ID: u8 = 0x32;
pub const DS_USB_OUTPUT_BYTES: usize = 47;
pub const DS_BT_OUTPUT_BYTES: usize = 77;
pub const DS_BT_HAPTICS_BYTES: usize = 141;
pub const DS_BT_HAPTICS_RATE_HZ: u32 = 3000;
pub const DS_BT_HAPTICS_FRAMES: usize = 32;
pub const DS_COMMON_BYTES: usize = 47;
pub const TRIGGER_EFFECT_BYTES: usize = 11;
pub const DS_FIRMWARE_FEATURE_REPORT_ID: u8 = 0x20;
/// Feature version 2.21: the first with the revised rumble emulation
pub const DS_VIBRATION_V2_FEATURE_VERSION: u16 = 0x0215;

const BT_COMMON_OFFSET: usize = 2;
const BT_TAG: u8 = 0x10;
const BT_OUTPUT_CRC_SEED: u8 = 0xa2;
const BT_HAPTICS_CTRL_HEADER: [u8; 8] = [0x91, 0x07, 0xfe, 0, 0, 0, 0, 0xff];
const BT_HAPTICS_SAMPLE_HEADER: [u8; 2] = [0x92, 0x40];

const FLAG0_COMPATIBLE_VIBRATION: u8 = 1 << 0;
const FLAG0_HAPTICS_SELECT: u8 = 1 << 1;
const FLAG0_RIGHT_TRIGGER: u8 = 1 << 2;
const FLAG0_LEFT_TRIGGER: u8 = 1 << 3;
const FLAG1_MIC_MUTE_LED: u8 = 1 << 0;
const FLAG1_POWER_SAVE: u8 = 1 << 1;
const FLAG1_LIGHTBAR: u8 = 1 << 2;
const FLAG1_PLAYER_LEDS: u8 = 1 << 4;
const FLAG1_HAPTICS_LPF: u8 = 1 << 5;
const FLAG1_VIBRATION_ATTENUATION: u8 = 1 << 6;
const FLAG2_LED_BRIGHTNESS: u8 = 1 << 0;
const FLAG2_LIGHTBAR_SETUP: u8 = 1 << 1;
const FLAG2_COMPATIBLE_VIBRATION2: u8 = 1 << 2;
const LIGHTBAR_SETUP_LIGHT_OUT: u8 = 1 << 1;

const C_FLAG0: usize = 0;
const C_FLAG1: usize = 1;
const C_MOTOR_RIGHT: usize = 2;
const C_MOTOR_LEFT: usize = 3;
const C_MUTE_LED: usize = 8;
const C_POWER_SAVE: usize = 9;
const C_RIGHT_TRIGGER: usize = 10;
const C_LEFT_TRIGGER: usize = 21;
const C_REDUCE_MOTOR_POWER: usize = 36;
const C_FLAG2: usize = 38;
const C_LIGHTBAR_SETUP: usize = 41;
const C_LED_BRIGHTNESS: usize = 42;
const C_PLAYER_LEDS: usize = 43;
const C_RGB: usize = 44;

const MODE_OFF: u8 = 0x05;
const MODE_FEEDBACK: u8 = 0x21;
const MODE_WEAPON: u8 = 0x25;
const MODE_VIBRATION: u8 = 0x26;

/// True for a DualSense or DualSense Edge.
#[must_use]
pub const fn is_dualsense(vendor_id: u16, product_id: u16) -> bool {
    vendor_id == SONY_VENDOR_ID && (product_id == DUALSENSE_PRODUCT_ID || product_id == DUALSENSE_EDGE_PRODUCT_ID)
}

/// JavaScript's `Math.round` (halves toward +∞).
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// The TypeScript's `clampInt`: rounded and clamped, non-finite → `lo`.
#[allow(clippy::cast_possible_truncation)]
fn clamp_int(v: f64, lo: i32, hi: i32) -> i32 {
    if v.is_finite() { js_round(v).clamp(f64::from(lo), f64::from(hi)) as i32 } else { lo }
}

#[allow(clippy::cast_sign_loss)]
fn clamp_u8(v: f64, lo: i32, hi: i32) -> u8 {
    clamp_int(v, lo.max(0), hi.min(255)) as u8
}

/// An adaptive-trigger effect. Positions are the trigger's ten travel zones (0 = released end, 9 = fully in).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TriggerEffect {
    Off,
    /// Resistance from `position` to the end of the travel, strength 1..8
    Feedback { position: f64, strength: f64 },
    /// Resistance per zone, 0 (none) .. 8
    Zones([f64; 10]),
    /// The trigger buzzes from `position` on: amplitude 1..8, frequency 1..255 Hz
    Vibration { position: f64, amplitude: f64, frequency_hz: f64 },
    /// A trigger that resists from `start` (2..7) and gives way at `end` (start + 1 .. 8), strength 1..8, like a gun's
    /// trigger break (not used by the game)
    Weapon { start: u8, end: u8, strength: u8 },
}

/// Packs 10 zone levels (0 = zone off, 1..8) into the active-zone mask and 3-bit values; false when all are off.
fn pack_zones(levels: &[f64; 10], out: &mut [u8]) -> bool {
    let mut active: u32 = 0;
    let mut values: u32 = 0;
    for (i, &l) in levels.iter().enumerate() {
        #[allow(clippy::cast_sign_loss)]
        let level = clamp_int(l, 0, 8) as u32;
        if level == 0 {
            continue;
        }
        active |= 1 << i;
        values |= ((level - 1) & 7) << (3 * i);
    }
    if active == 0 {
        return false;
    }
    out[1..3].copy_from_slice(&(active as u16).to_le_bytes());
    out[3..7].copy_from_slice(&values.to_le_bytes());
    true
}

fn from_position(position: f64, level: f64) -> [f64; 10] {
    let p = clamp_int(position, 0, 9);
    let l = f64::from(clamp_int(level, 0, 8));
    std::array::from_fn(|i| if i32::try_from(i).unwrap_or(i32::MAX) >= p { l } else { 0.0 })
}

/// Writes one trigger effect's 11 bytes. An effect that would do nothing is written as Off, as Sony's own encoder does.
///
/// # Panics
/// When `out` is shorter than [`TRIGGER_EFFECT_BYTES`].
pub fn encode_trigger_effect(effect: &TriggerEffect, out: &mut [u8]) {
    let out = &mut out[..TRIGGER_EFFECT_BYTES];
    out.fill(0);
    out[0] = MODE_OFF;
    match *effect {
        TriggerEffect::Off => {}
        TriggerEffect::Feedback { position, strength } => {
            if pack_zones(&from_position(position, strength), out) {
                out[0] = MODE_FEEDBACK;
            }
        }
        TriggerEffect::Zones(levels) => {
            if pack_zones(&levels, out) {
                out[0] = MODE_FEEDBACK;
            }
        }
        TriggerEffect::Vibration { position, amplitude, frequency_hz } => {
            let frequency = clamp_u8(frequency_hz, 0, 255);
            if frequency > 0 && pack_zones(&from_position(position, amplitude), out) {
                out[0] = MODE_VIBRATION;
                out[9] = frequency;
            } else {
                out.fill(0);
                out[0] = MODE_OFF;
            }
        }
        TriggerEffect::Weapon { start, end, strength } => {
            let start = start.clamp(2, 7);
            let end = end.clamp(start + 1, 8);
            let strength = strength.min(8);
            if strength > 0 {
                let zones: u16 = (1 << start) | (1 << end);
                out[0] = MODE_WEAPON;
                out[1..3].copy_from_slice(&zones.to_le_bytes());
                out[3] = strength - 1;
            }
        }
    }
}

/// Zone strengths ramping from `start_strength` at `start_zone` to `end_strength` at `end_zone`, held to the end of the
/// travel (Sony's slope feedback); zones before the start are free.
#[must_use]
pub fn slope_zones(start_zone: f64, end_zone: f64, start_strength: f64, end_strength: f64) -> [f64; 10] {
    let s0 = clamp_int(start_zone, 0, 8);
    let s1 = clamp_int(end_zone, s0 + 1, 9);
    std::array::from_fn(|i| {
        let i = i32::try_from(i).unwrap_or(i32::MAX);
        if i < s0 {
            0.0
        } else if i >= s1 {
            f64::from(clamp_int(end_strength, 0, 8))
        } else {
            f64::from(clamp_int(
                start_strength + ((end_strength - start_strength) * f64::from(i - s0)) / f64::from(s1 - s0),
                0,
                8,
            ))
        }
    })
}

/// Mic-mute LED.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MicLed {
    Off,
    On,
    Pulse,
}

/// Player-indicator LED brightness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LedBrightness {
    High,
    Medium,
    Low,
}

/// Everything the output report sets; `None` leaves that part of the pad alone (its valid flag stays clear).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DualSenseOutput {
    /// Rumble emulation 0..1: `.0` the heavy left motor, `.1` the light right one
    pub rumble: Option<(f64, f64)>,
    pub right_trigger: Option<TriggerEffect>,
    pub left_trigger: Option<TriggerEffect>,
    /// 0..255 each
    pub lightbar: Option<[f64; 3]>,
    /// Bit 0 the leftmost of five
    pub player_leds: Option<i64>,
    pub led_brightness: Option<LedBrightness>,
    pub mic_led: Option<MicLed>,
}

/// How to build the common block.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CommonBlockOptions {
    /// Firmware with the revised rumble emulation ([`uses_vibration_v2`])
    pub vibration_v2: bool,
    /// Release the start-up lightbar animation (once, after opening)
    pub lightbar_setup: bool,
    /// Configure the actuators for unattenuated Bluetooth 0x32 haptics
    pub bt_haptics_init: bool,
}

fn byte01(v: f64) -> u8 {
    clamp_u8(if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 } * 255.0, 0, 255)
}

/// The 47-byte block both transports share.
#[must_use]
pub fn build_common_block(output: &DualSenseOutput, options: &CommonBlockOptions) -> [u8; DS_COMMON_BYTES] {
    let mut c = [0u8; DS_COMMON_BYTES];
    let (mut f0, mut f1, mut f2) = (0u8, 0u8, 0u8);
    if let Some((low, high)) = output.rumble {
        f0 |= FLAG0_HAPTICS_SELECT;
        if options.vibration_v2 {
            f2 |= FLAG2_COMPATIBLE_VIBRATION2;
        } else {
            f0 |= FLAG0_COMPATIBLE_VIBRATION;
        }
        c[C_MOTOR_LEFT] = byte01(low);
        c[C_MOTOR_RIGHT] = byte01(high);
    }
    if let Some(e) = &output.right_trigger {
        f0 |= FLAG0_RIGHT_TRIGGER;
        encode_trigger_effect(e, &mut c[C_RIGHT_TRIGGER..]);
    }
    if let Some(e) = &output.left_trigger {
        f0 |= FLAG0_LEFT_TRIGGER;
        encode_trigger_effect(e, &mut c[C_LEFT_TRIGGER..]);
    }
    if let Some(m) = output.mic_led {
        f1 |= FLAG1_MIC_MUTE_LED;
        c[C_MUTE_LED] = match m {
            MicLed::Off => 0,
            MicLed::On => 1,
            MicLed::Pulse => 2,
        };
    }
    if let Some(rgb) = output.lightbar {
        f1 |= FLAG1_LIGHTBAR;
        for (k, v) in rgb.iter().enumerate() {
            c[C_RGB + k] = clamp_u8(*v, 0, 255);
        }
    }
    if let Some(leds) = output.player_leds {
        f1 |= FLAG1_PLAYER_LEDS;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let bits = (leds & 0x1f) as u8;
        c[C_PLAYER_LEDS] = bits;
    }
    if let Some(b) = output.led_brightness {
        f2 |= FLAG2_LED_BRIGHTNESS;
        c[C_LED_BRIGHTNESS] = match b {
            LedBrightness::High => 0,
            LedBrightness::Medium => 1,
            LedBrightness::Low => 2,
        };
    }
    if options.lightbar_setup {
        f2 |= FLAG2_LIGHTBAR_SETUP;
        c[C_LIGHTBAR_SETUP] = LIGHTBAR_SETUP_LIGHT_OUT;
    }
    if options.bt_haptics_init {
        f1 |= FLAG1_POWER_SAVE | FLAG1_HAPTICS_LPF | FLAG1_VIBRATION_ATTENUATION;
        c[C_POWER_SAVE] = 0;
        c[C_REDUCE_MOTOR_POWER] = 0;
    }
    c[C_FLAG0] = f0;
    c[C_FLAG1] = f1;
    c[C_FLAG2] = f2;
    c
}

const CRC_TABLE: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        t[n] = c;
        n += 1;
    }
    t
};

/// CRC-32 (IEEE, reflected), continued from `crc` (start with `0xffff_ffff`; the reports store its complement).
#[must_use]
pub fn crc32(bytes: &[u8], crc: u32) -> u32 {
    bytes.iter().fold(crc, |c, &b| CRC_TABLE[((c ^ u32::from(b)) & 0xff) as usize] ^ (c >> 8))
}

/// How the pad is connected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Usb,
    Bluetooth,
}

/// A report to send: its id and data (without the id byte).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OutputReport {
    pub report_id: u8,
    pub data: Vec<u8>,
}

impl OutputReport {
    /// The bytes as hidapi's `write` takes them: the id, then the data.
    #[must_use]
    pub fn with_id(&self) -> Vec<u8> {
        let mut v = Vec::with_capacity(self.data.len() + 1);
        v.push(self.report_id);
        v.extend_from_slice(&self.data);
        v
    }
}

fn seal_bt(report_id: u8, data: &mut [u8]) {
    let n = data.len() - 4;
    let c = crc32(&data[..n], crc32(&[BT_OUTPUT_CRC_SEED, report_id], 0xffff_ffff));
    data[n..].copy_from_slice(&(!c).to_le_bytes());
}

/// The output report for a transport. `seq` (0..15) numbers Bluetooth reports; `length` is the data length the pad's
/// descriptor gives (the defaults when `None`).
#[must_use]
pub fn build_output_report(common: &[u8; DS_COMMON_BYTES], transport: Transport, seq: u8, length: Option<usize>) -> OutputReport {
    match transport {
        Transport::Usb => {
            let mut data = vec![0u8; DS_COMMON_BYTES.max(length.unwrap_or(DS_USB_OUTPUT_BYTES))];
            data[..DS_COMMON_BYTES].copy_from_slice(common);
            OutputReport { report_id: DS_USB_OUTPUT_REPORT_ID, data }
        }
        Transport::Bluetooth => {
            let mut data = vec![0u8; (BT_COMMON_OFFSET + DS_COMMON_BYTES + 4).max(length.unwrap_or(DS_BT_OUTPUT_BYTES))];
            data[0] = (seq & 0x0f) << 4;
            data[1] = BT_TAG;
            data[BT_COMMON_OFFSET..BT_COMMON_OFFSET + DS_COMMON_BYTES].copy_from_slice(common);
            seal_bt(DS_BT_OUTPUT_REPORT_ID, &mut data);
            OutputReport { report_id: DS_BT_OUTPUT_REPORT_ID, data }
        }
    }
}

/// The Bluetooth HD-haptics report (0x32): up to 32 interleaved stereo frames of signed 8-bit PCM (stored as 0..255)
/// for the two voice coils at 3 kHz, then the CRC-32.
#[must_use]
pub fn build_bt_haptics_report(seq: u8, samples: &[u8], length: Option<usize>) -> OutputReport {
    let mut data = vec![0u8; DS_BT_HAPTICS_BYTES.max(length.unwrap_or(DS_BT_HAPTICS_BYTES))];
    data[0] = (seq & 0x0f) << 4;
    data[1..9].copy_from_slice(&BT_HAPTICS_CTRL_HEADER);
    data[9] = seq;
    data[10..12].copy_from_slice(&BT_HAPTICS_SAMPLE_HEADER);
    let n = samples.len().min(2 * DS_BT_HAPTICS_FRAMES);
    data[12..12 + n].copy_from_slice(&samples[..n]);
    seal_bt(DS_BT_HAPTICS_REPORT_ID, &mut data);
    OutputReport { report_id: DS_BT_HAPTICS_REPORT_ID, data }
}

/// The feature version (major << 8 | minor) from feature report 0x20, with or without its id byte first.
#[must_use]
pub fn parse_feature_version(report: &[u8]) -> Option<u16> {
    let offset = if report.len() >= 46 && report[0] == DS_FIRMWARE_FEATURE_REPORT_ID { 44 } else { 43 };
    let v = u16::from_le_bytes([*report.get(offset)?, *report.get(offset + 1)?]);
    (v > 0 && v < 0xffff).then_some(v)
}

/// Revised rumble: feature version 2.21 or later, every DualSense Edge, and unknown firmware.
#[must_use]
pub fn uses_vibration_v2(product_id: u16, feature_version: Option<u16>) -> bool {
    product_id == DUALSENSE_EDGE_PRODUCT_ID || feature_version.is_none_or(|v| v >= DS_VIBRATION_V2_FEATURE_VERSION)
}

/// One signed 8-bit PCM sample, −1..1, stored as a byte (two's complement).
#[must_use]
pub fn pcm_s8(v: f32) -> u8 {
    let v = if v.is_finite() { v.clamp(-1.0, 1.0) } else { 0.0 };
    #[allow(clippy::cast_possible_truncation)]
    let s = (v * 127.0).round() as i8;
    s.to_ne_bytes()[0]
}

/// Turns the 48 kHz stereo haptics stream into Bluetooth 0x32 reports: every 16 frames are averaged into one 3 kHz
/// frame, and every 32 of those make a report (about 94 a second).
#[derive(Clone, Debug)]
pub struct BtHapticsPacker {
    acc: (f32, f32),
    n: u32,
    frames: [u8; 2 * DS_BT_HAPTICS_FRAMES],
    filled: usize,
    seq: u8,
}

impl Default for BtHapticsPacker {
    fn default() -> Self {
        Self { acc: (0.0, 0.0), n: 0, frames: [0; 2 * DS_BT_HAPTICS_FRAMES], filled: 0, seq: 0 }
    }
}

impl BtHapticsPacker {
    /// 48 kHz frames per 3 kHz frame.
    pub const DECIMATION: u32 = 48_000 / DS_BT_HAPTICS_RATE_HZ;

    /// Adds one 48 kHz stereo frame; returns a report when one is full.
    pub fn push(&mut self, left: f32, right: f32) -> Option<OutputReport> {
        self.acc.0 += left;
        self.acc.1 += right;
        self.n += 1;
        if self.n < Self::DECIMATION {
            return None;
        }
        #[allow(clippy::cast_precision_loss)]
        let k = 1.0 / Self::DECIMATION as f32;
        self.frames[self.filled] = pcm_s8(self.acc.0 * k);
        self.frames[self.filled + 1] = pcm_s8(self.acc.1 * k);
        self.filled += 2;
        self.acc = (0.0, 0.0);
        self.n = 0;
        if self.filled < self.frames.len() {
            return None;
        }
        self.filled = 0;
        let report = build_bt_haptics_report(self.seq, &self.frames, None);
        self.seq = self.seq.wrapping_add(1);
        Some(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trig(e: &TriggerEffect) -> [u8; TRIGGER_EFFECT_BYTES] {
        let mut b = [0xaa; TRIGGER_EFFECT_BYTES];
        encode_trigger_effect(e, &mut b);
        b
    }

    #[test]
    fn weapon_follows_the_generator_layout() {
        assert_eq!(trig(&TriggerEffect::Weapon { start: 2, end: 5, strength: 8 }), [0x25, 0x24, 0, 7, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(trig(&TriggerEffect::Weapon { start: 7, end: 8, strength: 1 }), [0x25, 0x80, 0x01, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(trig(&TriggerEffect::Weapon { start: 0, end: 0, strength: 3 })[..4], [0x25, 0x0c, 0, 2], "clamped to 2..3");
        assert_eq!(trig(&TriggerEffect::Weapon { start: 3, end: 6, strength: 0 }), trig(&TriggerEffect::Off));
    }

    #[test]
    fn crc_is_ieee() {
        assert_eq!(!crc32(b"123456789", 0xffff_ffff), 0xcbf4_3926);
    }

    #[test]
    fn js_rounding() {
        assert!((js_round(2.5) - 3.0).abs() < f64::EPSILON);
        assert!((js_round(-2.5) + 2.0).abs() < f64::EPSILON);
        assert!(js_round(0.499_999_999_999_999_94).abs() < f64::EPSILON);
    }

    #[test]
    fn packer_emits_a_report_every_512_frames() {
        let mut p = BtHapticsPacker::default();
        let reports: Vec<_> = (0..1024).filter_map(|i| p.push(if i < 512 { 1.0 } else { -1.0 }, 0.0)).collect();
        assert_eq!(reports.len(), 2);
        assert_eq!(reports[0].data.len(), DS_BT_HAPTICS_BYTES);
        assert_eq!(reports[0].data[12], 127);
        assert_eq!(reports[1].data[12], 0x81);
        assert_eq!(reports[1].data[9], 1);
    }

    #[test]
    fn firmware() {
        let mut r = [0u8; 64];
        r[0] = DS_FIRMWARE_FEATURE_REPORT_ID;
        r[44..46].copy_from_slice(&0x0216u16.to_le_bytes());
        assert_eq!(parse_feature_version(&r), Some(0x0216));
        assert!(uses_vibration_v2(DUALSENSE_PRODUCT_ID, None));
        assert!(!uses_vibration_v2(DUALSENSE_PRODUCT_ID, Some(0x0110)));
        assert!(uses_vibration_v2(DUALSENSE_EDGE_PRODUCT_ID, Some(0x0110)));
        assert_eq!(parse_feature_version(&[0; 10]), None);
    }
}
