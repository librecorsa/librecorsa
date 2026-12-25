//! The classic Logitech wheel commands (G25, G27, Driving Force GT, G29, G923 for PlayStation in PC mode), as Linux
//! `drivers/hid/hid-lg4ff.c` sends them and the game's WebHID driver copies them: 7-byte output reports. Used natively
//! for the rev LEDs (the force goes through DirectInput or evdev, whose drivers speak these commands themselves).

#![forbid(unsafe_code)]

use super::hid_pid::{FieldLayout, force_to_raw};

/// One command, as written to the wheel's first Generic Desktop output report (7 data bytes).
pub type Command = [u8; 7];

/// `lg4ff_play`, `FF_CONSTANT`: level 0x80 is no force and switches slot 1 off; any other level plays in slot 1.
#[must_use]
pub const fn constant_force(level: u8) -> Command {
    if level == 0x80 { [0x13, 0, 0, 0, 0, 0, 0] } else { [0x11, 0x08, level, 0x80, 0, 0, 0] }
}

/// The level byte for the game's force (−1..1, + = right), as the WebHID driver writes it: the PID magnitude along +X
/// (the force negated, as on every other path) over 0..255 with 0 → 0x80. Linux plays a + magnitude at 0x4000 on
/// these wheels as + level and `lg4ff_play` adds 0x80, so this is the byte the kernel would send for the same effect.
#[must_use]
pub fn level_for_force(force: f64) -> u8 {
    let raw = force_to_raw(&LEVEL_FIELD, -force);
    u8::try_from(raw).unwrap_or(0x80)
}

/// The level as a PID field: 8 bits, 0..255, unsigned.
const LEVEL_FIELD: FieldLayout = FieldLayout { bit_offset: 0, bit_size: 8, min: 0, max: 255, signed: false, usages: None };

/// The rotations `lg4ff_set_range_g25` takes (deg, lock to lock).
pub const RANGE_MIN_DEG: u16 = 40;
pub const RANGE_MAX_DEG: u16 = 900;

/// `deg` as these wheels take it: clamped to [`RANGE_MIN_DEG`]..[`RANGE_MAX_DEG`], as `lg4ff_set_range` does.
#[must_use]
pub const fn range_deg(deg: u16) -> u16 {
    if deg < RANGE_MIN_DEG {
        RANGE_MIN_DEG
    } else if deg > RANGE_MAX_DEG {
        RANGE_MAX_DEG
    } else {
        deg
    }
}

/// `lg4ff_set_range_g25`: rotation lock to lock, 40..900°.
#[must_use]
pub const fn range(deg: u16) -> Command {
    let [lo, hi] = deg.to_le_bytes();
    [0xf8, 0x81, lo, hi, 0, 0, 0]
}

/// `lg4ff_set_leds`: bit 0 lights RPM1 … bit 4 RPM5.
#[must_use]
pub const fn leds(mask: u16) -> Command {
    [0xf8, 0x12, (mask & 0x1f) as u8, 0, 0, 0, 0]
}

/// `lg4ff_set_autocenter_default` for a non-MOMO wheel: 0 switches the centring spring off, else its parameters then on.
#[must_use]
pub fn autocenter(magnitude: u16) -> Vec<Command> {
    if magnitude == 0 {
        return vec![[0xf5, 0, 0, 0, 0, 0, 0]];
    }
    let m = u32::from(magnitude);
    let (mut a, b) = if m <= 0xaaaa { (0x0c * m, 0x80 * m) } else { (0x0c * 0xaaaa + 0x06 * (m - 0xaaaa), 0x80 * 0xaaaa + 0xff * (m - 0xaaaa)) };
    a >>= 1;
    let k = ((a / 0xaaaa) & 0xff) as u8;
    vec![[0xfe, 0x0d, k, k, ((b / 0xaaaa) & 0xff) as u8, 0, 0], [0x14, 0, 0, 0, 0, 0, 0]]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_match_hid_lg4ff() {
        assert_eq!(constant_force(0x80), [0x13, 0, 0, 0, 0, 0, 0]);
        assert_eq!(constant_force(0xc0), [0x11, 0x08, 0xc0, 0x80, 0, 0, 0]);
        assert_eq!(range(900), [0xf8, 0x81, 0x84, 0x03, 0, 0, 0]);
        assert_eq!((range_deg(360), range_deg(1080), range_deg(10)), (360, 900, 40));
        assert_eq!(leds(0b1_0101), [0xf8, 0x12, 0x15, 0, 0, 0, 0]);
        assert_eq!(leds(0xff), [0xf8, 0x12, 0x1f, 0, 0, 0, 0]);
        assert_eq!(autocenter(0), vec![[0xf5, 0, 0, 0, 0, 0, 0]]);
        // Full strength: a = (0x0c·0xaaaa + 6·0x5555) >> 1, k = a / 0xaaaa = 7; b / 0xaaaa = 0x80 + 0x7f = 0xff
        assert_eq!(autocenter(0xffff), vec![[0xfe, 0x0d, 0x07, 0x07, 0xff, 0, 0], [0x14, 0, 0, 0, 0, 0, 0]]);
    }

    #[test]
    fn levels() {
        assert_eq!(level_for_force(0.0), 0x80);
        assert_eq!(level_for_force(1.0), 0x00, "+ = right is a − PID magnitude");
        assert_eq!(level_for_force(-1.0), 0xff);
        assert_eq!(level_for_force(f64::NAN), 0x80);
    }
}
